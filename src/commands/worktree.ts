import confirm from '@inquirer/confirm';
import select from '@inquirer/select';
import { execFile } from 'node:child_process';
import { mkdir, readdir, realpath, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify, TextDecoder } from 'node:util';
import { runScans } from '../scanners/index.js';
import { formatSize, sanitizeDisplayName } from '../utils/index.js';
import { notifyCleanupComplete } from '../notifications.js';
import { measureCleanupVolumes, printFreeSpaceChanges } from '../utils/volumes.js';

function run(cwd: string, executable: string, ...args: string[]): Promise<Buffer> {
  return new Promise((resolveOutput, reject) => {
    execFile(executable, args, { cwd, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolveOutput(stdout);
    });
  });
}

function git(cwd: string, ...args: string[]): Promise<Buffer> {
  return run(cwd, 'git', ...args);
}

export async function addClonedWorktree(path: string, branch?: string): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new Error('Copy-on-write worktrees require macOS and a shared APFS volume.');
  }

  const source = await realpath((await git(process.cwd(), 'rev-parse', '--show-toplevel')).toString().replace(/\n$/, ''));
  const requestedPath = resolve(path);
  const target = join(await realpath(dirname(requestedPath)), basename(requestedPath));
  const fromSource = relative(source, target);
  if (!fromSource || (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith('..' + sep))) {
    throw new Error('Choose a worktree path outside the source checkout.');
  }
  const [sourceStat, parentStat, volumes] = await Promise.all([
    stat(source), stat(dirname(target)), run(source, '/bin/df', '-P', source),
  ]);
  const device = volumes.toString().split('\n')[1]?.trim().split(/\s+/)[0];
  if (sourceStat.dev !== parentStat.dev || !device?.startsWith('/dev/')) {
    throw new Error('Choose a destination on the same APFS volume as the source checkout.');
  }
  const info = await run(source, '/usr/sbin/diskutil', 'info', '-plist', device);
  if (!/<key>FilesystemType<\/key>\s*<string>apfs<\/string>/.test(info.toString())) {
    throw new Error('Copy-on-write worktrees require an APFS volume.');
  }
  if (branch) await git(source, 'check-ref-format', '--branch', branch);

  const commit = (await git(source, 'rev-parse', 'HEAD')).toString().trim();
  const status = await git(source, 'status', '--porcelain=v1', '--untracked-files=no');
  if (status.length) throw new Error('Commit or stash tracked changes in the source checkout first.');

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const tree = decoder.decode(await git(source, 'ls-tree', '-rz', commit));
  const entries = tree.split('\0').filter(Boolean).map(entry => {
    const tab = entry.indexOf('\t');
    return { mode: entry.slice(0, 6), path: entry.slice(tab + 1) };
  });
  if (entries.some(entry => !['100644', '100755', '120000'].includes(entry.mode))) {
    throw new Error('Copy-on-write worktrees currently require a checkout without submodules.');
  }

  // Reserve a new directory so rollback cannot remove a pre-existing checkout.
  await mkdir(target);
  try {
    await git(source, 'worktree', 'add', '--detach', '--no-checkout', '--', target, commit);
  } catch (error) {
    await rmdir(target).catch(() => {});
    throw error;
  }

  try {
    const filesByDirectory = new Map<string, string[]>();
    for (const entry of entries) {
      const directory = dirname(entry.path);
      const files = filesByDirectory.get(directory) ?? [];
      files.push(join(source, entry.path));
      filesByDirectory.set(directory, files);
    }
    const directories = [...filesByDirectory];
    // Wait for each batch before rolling back so copies cannot outlive cleanup.
    for (let offset = 0; offset < directories.length; offset += 16) {
      const copies = await Promise.allSettled(directories.slice(offset, offset + 16).map(async ([directory, files]) => {
        const destination = join(target, directory);
        await mkdir(destination, { recursive: true });
        for (let start = 0; start < files.length; start += 64) {
          await run(source, '/bin/cp', '-cPp', ...files.slice(start, start + 64), destination);
        }
      }));
      const failure = copies.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    }

    // Refresh against the committed tree so edits or a sparse source cannot silently
    // produce a new checkout with different contents.
    await git(target, 'read-tree', commit);
    await git(target, 'update-index', '--really-refresh');
    if (branch) await git(target, 'switch', '-c', branch);
  } catch (error) {
    try {
      await git(source, 'worktree', 'remove', '--force', '--', target);
    } catch {
      throw new Error(`Could not create or remove the incomplete worktree at ${target}.`, { cause: error });
    }
    throw new Error(`Could not finish the copy-on-write worktree: ${error instanceof Error ? error.message : error}`, { cause: error });
  }

  console.log(`Created copy-on-write worktree at ${target}`);
}

const readProcessList = promisify(execFile);

async function processDirectories(): Promise<string[] | null> {
  try {
    const { stdout } = await readProcessList('/usr/sbin/lsof', ['-nP', '-d', 'cwd', '-F0n'], {
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const paths = stdout.split('\0').filter(field => field.startsWith('n/')).map(field => field.slice(1));
    return paths.length ? paths : null;
  } catch {
    return null;
  }
}

function containsPath(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

async function removableWorktree(path: string, directories: string[] | null) {
  const target = await realpath(path);
  if (!directories) throw new Error('Could not verify whether a process is using this worktree.');
  if (directories.some(directory => containsPath(target, directory) || containsPath(path, directory))) {
    throw new Error('A process is working inside this checkout.');
  }
  if (containsPath(target, await realpath(process.cwd()))) {
    throw new Error('Exit this worktree before removing it.');
  }

  let topLevel: string;
  let commonDir: string;
  let gitDir: string;
  try {
    [topLevel, commonDir, gitDir] = await Promise.all([
      git(target, 'rev-parse', '--show-toplevel'),
      git(target, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
      git(target, 'rev-parse', '--absolute-git-dir'),
    ]).then(paths => Promise.all(paths.map(value => realpath(value.toString().replace(/\n$/, '')))));
  } catch {
    throw new Error('Git could not verify this linked worktree. It needs manual review.');
  }

  if (topLevel !== target || dirname(gitDir) !== join(commonDir, 'worktrees')) {
    throw new Error('Git could not verify this linked worktree. It needs manual review.');
  }

  const metadata = new Set(await readdir(gitDir));
  if (metadata.has('locked')) throw new Error('Git has locked this worktree.');
  if (['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'sequencer']
      .some(entry => metadata.has(entry))) {
    throw new Error('A Git operation is in progress in this worktree.');
  }

  const [head, status, index, reflog, identity] = await Promise.all([
    git(target, 'rev-parse', 'HEAD'),
    git(target, '--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'),
    git(target, 'ls-files', '-v', '-z'),
    git(target, 'reflog', 'show', '--format=%H', 'HEAD'),
    stat(target),
  ]);
  if (status.length) throw new Error('This worktree contains modified, untracked, or ignored files.');
  if (index.toString().split('\0').some(entry => /^[a-zS] /.test(entry))) {
    throw new Error('This worktree has files marked to skip Git status checks. It needs manual review.');
  }
  const commit = head.toString().trim();

  try {
    await git(dirname(target), `--git-dir=${commonDir}`, 'merge-base', '--is-ancestor', commit, 'HEAD');
  } catch {
    throw new Error('This worktree has commits that are not in the primary checkout’s history, or Git could not verify its history.');
  }

  // Removing a worktree also removes its HEAD reflog.
  const previousHeads = [...new Set(reflog.toString().trim().split('\n').filter(Boolean))];
  for (let offset = 0; offset < previousHeads.length; offset += 128) {
    const unique = await git(dirname(target), `--git-dir=${commonDir}`, 'rev-list',
      '--single-worktree', '--max-count=1', ...previousHeads.slice(offset, offset + 128), '--not', '--all');
    if (unique.length) throw new Error('This worktree’s reflog contains commits without a shared Git ref.');
  }

  return { target, commonDir, commit, device: identity.dev, inode: identity.ino };
}

export async function reviewAgentWorktrees(notify = false, readDirectories = processDirectories): Promise<void> {
  console.log('Looking for older and orphaned worktrees…');
  const { results } = await runScans(['git-worktrees']);
  const result = results[0];
  if (result?.error) throw new Error(result.error);
  if (!result?.items.length) {
    console.log('No older or orphaned worktrees found.');
    return;
  }

  const directories = await readDirectories();
  const eligible = new Map<string, Awaited<ReturnType<typeof removableWorktree>>>();
  const choices = [];
  for (const item of result.items) {
    const choice = {
      name: `${sanitizeDisplayName(item.path)} · ${formatSize(item.size)} · ${item.detail ?? 'older worktree'}`,
      value: item.path,
    };
    try {
      eligible.set(item.path, await removableWorktree(item.path, directories));
      choices.push({ ...choice, description: 'Clean checkout with commits in the primary checkout’s history.' });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      choices.push({ ...choice, disabled: sanitizeDisplayName(reason.split('\n')[0]) });
    }
  }

  const path = await select({
    message: 'Review a worktree',
    choices: [...choices, { name: 'Back', value: null }],
  });
  if (path === null) return;
  const reviewed = eligible.get(path);
  if (!reviewed) return;

  try {
    if (!await confirm({ message: `Remove ${sanitizeDisplayName(reviewed.target)}?`, default: false })) return;

    await removeReviewedWorktree(path, reviewed, notify, readDirectories);
  } catch (error) {
    console.log(error instanceof Error ? error.message : String(error));
  }
}


export async function removeAgentWorktree(path: string, apply: boolean, notify = false): Promise<void> {
  const { results } = await runScans(['git-worktrees']);
  const result = results[0];
  if (result?.error) throw new Error(result.error);
  const candidate = await realpath(path);
  if (!result?.items.some(item => item.path === candidate)) {
    throw new Error('Select an eligible checkout from scan --category git-worktrees --verbose.');
  }
  const reviewed = await removableWorktree(candidate, await processDirectories());
  if (!apply) {
    console.log(`[DRY RUN] Would remove ${sanitizeDisplayName(reviewed.target)}.`);
    return;
  }
  await removeReviewedWorktree(candidate, reviewed, notify);
}

async function removeReviewedWorktree(
  path: string,
  reviewed: Awaited<ReturnType<typeof removableWorktree>>,
  notify: boolean,
  readDirectories = processDirectories,
): Promise<void> {
  const volumesBefore = await measureCleanupVolumes([reviewed.target]);
  const current = await removableWorktree(path, await readDirectories());
  if (current.target !== reviewed.target || current.commonDir !== reviewed.commonDir
      || current.commit !== reviewed.commit || current.device !== reviewed.device || current.inode !== reviewed.inode) {
    throw new Error('The worktree changed during review. Scan again before removing it.');
  }
  await git(dirname(current.target), `--git-dir=${current.commonDir}`, 'worktree', 'remove', '--', current.target);
  console.log(`Removed ${sanitizeDisplayName(current.target)}.`);
  const freeSpaceChange = await printFreeSpaceChanges(volumesBefore);
  if (notify) notifyCleanupComplete('Removed 1 Git worktree', freeSpaceChange);
}
