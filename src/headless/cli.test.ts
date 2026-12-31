import { describe, it, expect, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cacheFindings, directoryBytes, reviewWorktrees } from './review.js';

function cli(args: string[]) {
  return spawnSync('bun', ['src/index.ts', ...args], { input: '', encoding: 'utf8', timeout: 20_000, windowsHide: true });
}
describe('headless CLI', () => {
  it('returns a structured actionable error with stdin closed instead of opening a menu', () => {
    const result = cli(['--ndjson']);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    const records = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(records[0]).toMatchObject({ schemaVersion: 1, type: 'error' });
    expect(result.stderr).toBe('');
  });
  it('reports nested argument errors in a single machine record', () => {
    const result = cli(['packages', 'upgrade', '--unknown', '--ndjson']);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).error.message).toContain('--unknown');
    expect(result.stderr).toBe('');
  });
  it('rejects an unspecified upgrade without discovery or prompts', () => {
    const result = cli(['packages', 'upgrade', '--ndjson']);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).type).toBe('error');
  });
  it('reviews worktrees as parseable NDJSON with stdin closed', () => {
    const result = cli(['--ndjson', 'review', 'worktrees', '--root', process.cwd()]);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    const records = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(records[0].type).toBe('worktree');
    expect(records.at(-1).type).toBe('completion');
    expect(records[0].data.removalEligible).toBe(false);
    expect(result.stderr).toBe('');
  });
});
describe('read-only cache measurement', () => {
  it.runIf(process.platform !== 'win32')('reviews the Linux cache under XDG_CACHE_HOME', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cmm-xdg-'));
    try {
      const pip = join(root, 'pip');
      await mkdir(pip);
      await writeFile(join(pip, 'fixture'), 'abc');
      vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
      // Keep every cache lookup inside the fixture, including non-XDG paths.
      vi.stubEnv('HOME', root);
      vi.stubEnv('BUN_INSTALL', join(root, '.bun'));
      vi.stubEnv('GRADLE_USER_HOME', join(root, '.gradle'));
      vi.stubEnv('XDG_DATA_HOME', join(root, 'data'));
      vi.stubEnv('XDG_CACHE_HOME', root);
      expect(await cacheFindings()).toContainEqual({
        category: 'dev-cache', name: 'pip', path: pip, bytes: 3, readOnly: true,
      });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('counts files without changing them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cmm-test-'));
    try {
      await mkdir(join(root, 'cache'));
      await writeFile(join(root, 'cache', 'data'), '12345');
      await symlink(join(root, 'cache'), join(root, 'junction'), 'junction');
      expect(await directoryBytes(root)).toBe(5);
      expect(await directoryBytes(join(root, 'junction'))).toBe(0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

it('reviews a locked agent checkout once across overlapping repository roots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cmm-review-'));
  const target = join(root, '.claude', 'worktrees', 'agent checkout');
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
  try {
    git('init');
    await writeFile(join(root, '.gitignore'), '.env\n');
    git('add', '.gitignore');
    git('-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'initial');
    git('branch', 'tracking-fixture');
    git('branch', '--set-upstream-to=tracking-fixture');
    git('worktree', 'add', '--detach', target);
    git('worktree', 'lock', target);
    await writeFile(join(target, '.env'), 'local');
    const records = await reviewWorktrees([root, target]);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ upstream: { status: 'known', ahead: 0, behind: 0 } });
    expect(records[1]).toMatchObject({ agent: 'claude', primary: false, detached: true, locked: true,
      dirty: false, hasIgnoredFiles: true, commitsAbsentFromPrimary: 0, primaryHead: records[0].head, upstream: { status: 'unknown' }, removalEligible: false });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
