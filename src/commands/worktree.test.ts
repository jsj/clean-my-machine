import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import confirm from '@inquirer/confirm';
import select from '@inquirer/select';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runScans } from '../scanners/index.js';
import { CATEGORIES } from '../types.js';
import { notifyCleanupComplete } from '../notifications.js';
import { addClonedWorktree, removeAgentWorktree, reviewAgentWorktrees as review } from './worktree.js';

vi.mock('@inquirer/confirm', () => ({ default: vi.fn() }));
vi.mock('@inquirer/select', () => ({ default: vi.fn() }));
vi.mock('../scanners/index.js', () => ({ runScans: vi.fn() }));
vi.mock('../notifications.js', () => ({ notifyCleanupComplete: vi.fn() }));

// Keep Git real. Only the macOS lsof probe needs a stand-in elsewhere.
const reviewAgentWorktrees = (notify = false) => process.platform === 'darwin' ? review(notify) : review(notify, async () => [process.cwd()]);
let directory: string;
let source: string;
let target: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  directory = await realpath(await mkdtemp(join(tmpdir(), 'cmm-remove-worktree-')));
  source = join(directory, 'source');
  target = join(directory, 'target');
  git(directory, 'init', '-q', source);
  await writeFile(join(source, '.gitignore'), '.env\n');
  git(source, 'add', '.gitignore');
  git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
  git(source, 'worktree', 'add', '--detach', target);
  const item = { path: target, name: 'target', size: 1, isDirectory: true };
  vi.mocked(runScans).mockResolvedValue({
    results: [{ category: CATEGORIES['git-worktrees'], items: [item], totalSize: 1 }],
    totalItems: 1,
    totalSize: 1,
  });
  vi.mocked(select).mockResolvedValue(target);
  vi.mocked(confirm).mockResolvedValue(true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
});

it('removes a confirmed clean linked worktree through Git', async () => {
  await reviewAgentWorktrees();

  expect(confirm).toHaveBeenCalledOnce();
  expect(existsSync(target)).toBe(false);
  expect(git(source, 'worktree', 'list')).not.toContain('target');
  expect(notifyCleanupComplete).not.toHaveBeenCalled();
});

it.each(['untracked.txt', '.env', '.gitignore'])('preserves worktrees with local changes to %s', async file => {
  await writeFile(join(target, file), 'local content');
  await reviewAgentWorktrees();

  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(join(target, file))).toBe(true);
});

it('preserves detached commits absent from the primary checkout', async () => {
  git(target, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'Unique');
  await reviewAgentWorktrees();

  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(target)).toBe(true);
});

it('checks again after confirmation before removing anything', async () => {
  vi.mocked(confirm).mockImplementation(async () => {
    await writeFile(join(target, '.env'), 'added during review');
    return true;
  });
  await reviewAgentWorktrees();

  expect(existsSync(join(target, '.env'))).toBe(true);
});

it('preserves a worktree whose reflog holds a detached commit', async () => {
  git(target, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'Unique');
  git(target, 'reset', '--hard', 'HEAD^');
  await reviewAgentWorktrees();

  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(target)).toBe(true);
});

it('preserves a worktree with changes hidden from Git status', async () => {
  git(target, 'update-index', '--assume-unchanged', '.gitignore');
  await writeFile(join(target, '.gitignore'), 'local content');
  await reviewAgentWorktrees();

  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(target)).toBe(true);
});

it.skipIf(process.platform !== 'darwin')('shows why a worktree with an active process is protected', async () => {
  const child = spawn('/bin/sleep', ['30'], { cwd: target });
  try {
    await once(child, 'spawn');
    await reviewAgentWorktrees();

    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      choices: expect.arrayContaining([expect.objectContaining({
        value: target,
        disabled: 'A process is working inside this checkout.',
      })]),
    }));
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(target)).toBe(true);
  } finally {
    child.kill();
    await once(child, 'exit');
  }
});

it.skipIf(process.platform !== 'darwin')('rechecks for processes that start during confirmation', async () => {
  let active: ReturnType<typeof spawn> | undefined;
  try {
    vi.mocked(confirm).mockImplementation(async () => {
      active = spawn('/bin/sleep', ['30'], { cwd: target });
      await once(active, 'spawn');
      return true;
    });

    await reviewAgentWorktrees();
    expect(confirm).toHaveBeenCalledOnce();
    expect(existsSync(target)).toBe(true);
  } finally {
    if (active) {
      active.kill();
      await once(active, 'exit');
    }
  }
});

it('protects a locked worktree and explains why', async () => {
  git(source, 'worktree', 'lock', target);
  await reviewAgentWorktrees();

  expect(select).toHaveBeenCalledWith(expect.objectContaining({
    choices: expect.arrayContaining([expect.objectContaining({
      value: target,
      disabled: 'Git has locked this worktree.',
    })]),
  }));
  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(target)).toBe(true);
});

it('returns to the menu when there are no worktrees', async () => {
  vi.mocked(runScans).mockResolvedValue({ results: [], totalItems: 0, totalSize: 0 });

  await reviewAgentWorktrees();

  expect(select).not.toHaveBeenCalled();
});

it('reports scan errors before offering removal', async () => {
  vi.mocked(runScans).mockResolvedValue({
    results: [{ category: CATEGORIES['git-worktrees'], items: [], totalSize: 0, error: 'Scan failed' }],
    totalItems: 0,
    totalSize: 0,
  });

  await expect(reviewAgentWorktrees()).rejects.toThrow('Scan failed');
  expect(select).not.toHaveBeenCalled();
});

it('leaves the checkout intact when returning to the menu or declining removal', async () => {
  vi.mocked(select).mockResolvedValueOnce(null);
  await reviewAgentWorktrees();
  expect(confirm).not.toHaveBeenCalled();

  vi.mocked(confirm).mockResolvedValueOnce(false);
  await reviewAgentWorktrees();
  expect(confirm).toHaveBeenCalledOnce();
  expect(existsSync(target)).toBe(true);
});

it('preserves a directory that Git cannot verify as a linked checkout', async () => {
  // Git for Windows marks this file hidden, so open it without O_CREAT.
  await writeFile(join(target, '.git'), 'gitdir: /missing-worktree-metadata\n', { flag: 'r+' });
  await reviewAgentWorktrees();

  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(target)).toBe(true);
});

it('preserves a worktree while a Git operation is in progress', async () => {
  const gitDir = git(target, 'rev-parse', '--absolute-git-dir').trim();
  await writeFile(join(gitDir, 'MERGE_HEAD'), git(target, 'rev-parse', 'HEAD'));
  await reviewAgentWorktrees();

  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(target)).toBe(true);
});

it('notifies only after an opted-in worktree removal succeeds', async () => {
  vi.mocked(notifyCleanupComplete).mockImplementation(() => {
    expect(existsSync(target)).toBe(false);
  });

  await reviewAgentWorktrees(true);

  expect(notifyCleanupComplete).toHaveBeenCalledOnce();
  expect(notifyCleanupComplete).toHaveBeenCalledWith('Removed 1 Git worktree', expect.any(Number));
});

it('does not notify when an opted-in removal is declined', async () => {
  vi.mocked(confirm).mockResolvedValue(false);
  await reviewAgentWorktrees(true);

  expect(existsSync(target)).toBe(true);
  expect(notifyCleanupComplete).not.toHaveBeenCalled();
});

it.runIf(process.platform === 'darwin')('creates an APFS clone from the committed files only', async () => {
  const destination = join(directory, 'cloned');
  await writeFile(join(source, '.env'), 'local secret');
  vi.spyOn(process, 'cwd').mockReturnValue(source);
  await addClonedWorktree(destination, 'fixture-cloned');
  expect(await readFile(join(destination, '.gitignore'), 'utf8')).toBe('.env\n');
  expect(existsSync(join(destination, '.env'))).toBe(false);
  expect(git(destination, 'status', '--porcelain')).toBe('');
  expect(git(destination, 'branch', '--show-current').trim()).toBe('fixture-cloned');
});

it.runIf(process.platform === 'darwin')('rejects a nested target or dirty source before creating an APFS clone', async () => {
  vi.spyOn(process, 'cwd').mockReturnValue(source);
  await expect(addClonedWorktree(join(source, 'nested'))).rejects.toThrow('outside the source checkout');
  await writeFile(join(source, '.gitignore'), '*.local\n');
  await expect(addClonedWorktree(join(directory, 'dirty'))).rejects.toThrow('Commit or stash tracked changes');
});

it.runIf(process.platform === 'darwin')('previews and applies explicit worktree removal', async () => {
  await removeAgentWorktree(target, false);
  expect(existsSync(target)).toBe(true);
  await removeAgentWorktree(target, true);
  expect(existsSync(target)).toBe(false);
});

it.runIf(process.platform === 'darwin')('rolls back a clone when the requested branch already exists', async () => {
  const destination = join(directory, 'rollback');
  git(source, 'branch', 'existing');
  vi.spyOn(process, 'cwd').mockReturnValue(source);
  await expect(addClonedWorktree(destination, 'existing')).rejects.toThrow('Could not finish the copy-on-write worktree');
  expect(existsSync(destination)).toBe(false);
  expect(git(source, 'worktree', 'list')).not.toContain(destination);
});

it.runIf(process.platform === 'darwin')('does not remove unlisted or locked worktrees through explicit removal', async () => {
  await expect(removeAgentWorktree(source, true)).rejects.toThrow('Select an eligible checkout');
  git(source, 'worktree', 'lock', target);
  await expect(removeAgentWorktree(target, true)).rejects.toThrow(/locked/i);
  expect(existsSync(target)).toBe(true);
});
