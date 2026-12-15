import { lstat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

// Read only: never follow junctions/symlinks or treat package stores as disposable.
export async function directoryBytes(path: string, device?: number): Promise<number> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || (device !== undefined && info.dev !== device)) return 0;
  if (!info.isDirectory()) return info.size;
  let size = 0;
  for (const entry of await readdir(path)) size += await directoryBytes(join(path, entry), device);
  return size;
}
export async function cacheFindings() {
  const home = homedir();
  const local = process.env.LOCALAPPDATA;
  const xdgCache = process.env.XDG_CACHE_HOME;
  const linuxCache = xdgCache && isAbsolute(xdgCache) ? xdgCache : join(home, '.cache');
  const paths = process.platform === 'darwin' ? [
    ['npm', join(home, '.npm', '_cacache')], ['yarn', join(home, 'Library', 'Caches', 'Yarn')],
    ['pip', join(home, 'Library', 'Caches', 'pip')], ['bun', join(home, '.bun', 'install', 'cache')],
    ['gradle', join(home, '.gradle', 'caches')],
  ] : process.platform === 'linux' ? [
    ['npm', join(home, '.npm', '_cacache')],
    ['yarn', join(linuxCache, 'yarn')],
    ['pip', join(linuxCache, 'pip')],
    ['bun', join(process.env.BUN_INSTALL || join(home, '.bun'), 'install', 'cache')],
    ['gradle', join(process.env.GRADLE_USER_HOME || join(home, '.gradle'), 'caches')],
    ['nuget', join(process.env.XDG_DATA_HOME && isAbsolute(process.env.XDG_DATA_HOME) ? process.env.XDG_DATA_HOME : join(home, '.local', 'share'), 'NuGet', 'http-cache')],
  ] : [
    ...(local ? [['npm', join(local, 'npm-cache', '_cacache')], ['pip', join(local, 'pip', 'Cache')], ['yarn', join(local, 'Yarn', 'Cache')]] : []),
    ['bun', join(process.env.BUN_INSTALL ?? join(home, '.bun'), 'install', 'cache')],
    ['gradle', join(process.env.GRADLE_USER_HOME ?? join(home, '.gradle'), 'caches')],
    ['nuget', join(local ?? join(home, 'AppData', 'Local'), 'NuGet', 'v3-cache')],
  ];
  const findings = [];
  for (const [name, path] of paths) {
    try { findings.push({ category: 'dev-cache', name, path, bytes: await directoryBytes(path), readOnly: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') findings.push({ category: 'dev-cache', name, path, error: String(error), readOnly: true });
    }
  }
  return findings;
}

async function git(root: string, ...args: string[]) {
  const { stdout } = await exec('git', ['--no-optional-locks', '-C', root, ...args], {
    timeout: 15_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
  });
  return stdout;
}

async function upstreamState(path: string, head?: string) {
  if (!head || /^0+$/.test(head)) return { status: 'unknown' };
  try {
    const ref = (await git(path, 'rev-parse', '--symbolic-full-name', '@{upstream}')).trim();
    const counts = await git(path, 'rev-list', '--left-right', '--count', head + '...' + ref);
    const [ahead, behind] = counts.trim().split(/\s+/).map(Number);
    return { status: 'known', ref, ahead, behind, source: 'local-refs' };
  } catch {
    return { status: 'unknown' };
  }
}

async function checkoutState(path: string, head?: string, primaryHead?: string) {
  try {
    const status = await git(path, 'status', '--porcelain=v1', '--untracked-files=all',
      '--ignored=matching', '--ignore-submodules=none');
    const lines = status.split('\n').filter(Boolean);
    const commitsAbsentFromPrimary = head && primaryHead && !/^0+$/.test(head) && !/^0+$/.test(primaryHead)
      ? Number(await git(path, 'rev-list', '--count', primaryHead + '..' + head)) : null;
    return { dirty: lines.some(line => !line.startsWith('!! ')),
      hasIgnoredFiles: lines.some(line => line.startsWith('!! ')), commitsAbsentFromPrimary };
  } catch (error) {
    return { dirty: null, error: String(error) };
  }
}

function field(fields: string[], key: string) {
  return fields.find(value => value.startsWith(key + ' '))?.slice(key.length + 1);
}

export async function reviewWorktrees(roots: string[]) {
  if (!roots.length) throw new Error('Supply --root <repository> (repeatable). No worktrees are removed.');
  const records = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const list = await git(root, 'worktree', 'list', '--porcelain', '-z');
    const entries = list.split('\0\0').filter(Boolean).map(block => block.split('\0'));
    const primaryHead = field(entries[0] ?? [], 'HEAD');
    for (const [index, fields] of entries.entries()) {
      const path = field(fields, 'worktree');
      if (!path || seen.has(path)) continue;
      seen.add(path);
      const head = field(fields, 'HEAD');
      const bare = fields.includes('bare');
      const prunable = fields.some(field => field.startsWith('prunable'));
      const agent = /(?:^|[\\/])\.(codex|claude|cursor)[\\/]worktrees[\\/]/i.exec(path)?.[1].toLowerCase();
      const state = bare || prunable ? { dirty: null } : await checkoutState(path, head, primaryHead);
      const branch = field(fields, 'branch');
      const upstream = branch && !prunable && !bare ? await upstreamState(path, head) : { status: 'unknown' };
      records.push({ root, path, primary: index === 0, agent, head, primaryHead, upstream, bare, branch,
        detached: fields.includes('detached'), locked: fields.some(field => field.startsWith('locked')),
        lockReason: field(fields, 'locked'), prunable, pruneReason: field(fields, 'prunable'),
        ...state, removalEligible: false,
        review: 'Read-only review. Verify process use, hidden index changes and reflogs before removal.' });
    }
  }
  return records;
}
