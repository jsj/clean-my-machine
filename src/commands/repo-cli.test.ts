import { tmpdir as fixtureTmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { realpath, mkdtemp, mkdir, writeFile, rm, readFile } from 'fs/promises';
import { join, resolve } from 'path';
import { writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
let home: string; let root: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(fixtureTmpdir(), 'mac-cleaner-cli-integration-'))); root = join(home, 'projects');
  await mkdir(join(root, 'target'), { recursive: true }); await writeFile(join(root, 'Cargo.toml'), ''); await writeFile(join(root, 'target/file'), 'data');
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });
function cli(args: string[], supportsMacCommands = true) {
  // An isolated os.homedir mock avoids reading the user's config in this subprocess.
  const source = `import { mock } from 'bun:test'; import * as os from 'os'; mock.module('os', () => ({ ...os, homedir: () => ${JSON.stringify(home)} })); mock.module(${JSON.stringify(resolve('src/platform.ts'))}, () => ({ supportsMacCommands: ${supportsMacCommands} })); process.argv = ['bun', 'mac-cleaner', ...${JSON.stringify(args)}]; await import(${JSON.stringify(resolve('src/index.ts'))});`;
  const harness = join(home, 'invoke.ts'); writeFileSync(harness, source);
  const result = spawnSync('bun', [harness], { encoding: 'utf8', timeout: 15000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: () => { if (!result.stdout) throw new Error(result.stderr); return JSON.parse(result.stdout); } };
}
it('keeps scan summary keys, emits metadata and honors roots before a subcommand', () => {
  const scan = cli(['--root', root, 'scan', '--category', 'rust-artifacts', '--json', '--verbose']);
  expect(scan.status, scan.stderr + scan.stdout).toBe(0);
  expect(scan.json()).toMatchObject({ totalItems: 1, totalSize: 4, categories: [{ items: [{ path: join(root, 'target'), size: 4, fileCount: 1, id: expect.any(String), newestEntryModifiedAt: expect.any(String) }] }] });
});
it('honors global dry-run and performs real fixture-only JSON cleanup after --yes', async () => {
  const args = ['--root', root, 'clean', '--categories', 'rust-artifacts', '--json'];
  const simulated = cli(['--dry-run', ...args]);
  expect(simulated.status, simulated.stderr + simulated.stdout).toBe(0); expect(simulated.json()).toMatchObject({ totalCleanedItems: 0, wouldCleanItems: 1 });
  expect(await readFile(join(root, 'target/file'), 'utf8')).toBe('data');
  const actual = cli([...args, '--yes']);
  expect(actual.status).toBe(0); expect(actual.json()).toMatchObject({ totalCleanedItems: 1, totalFreedSpace: 4 });
});
it('emits one JSON failure for malformed keep policy and incompatible live flags', () => {
  const bad = cli(['clean', '--root', root, '--categories', 'rust-artifacts', '--json', '--dry-run', '--exclude', '../bad']);
  expect(bad.status).toBe(1); expect(bad.json().errors[0].error).toBe('INVALID_EXCLUSIONS');
  const live = cli(['--live', 'clean', '--all', '--json', '--dry-run']);
  expect(live.status).toBe(1); expect(live.json().errors[0].error).toContain('--live and --json');
});


it('simulates configured backup without creating a session directory', async () => {
  await writeFile(join(home, '.maccleanerrc'), JSON.stringify({ backupEnabled: true }));
  const result = cli(['clean', '--root', root, '--categories', 'rust-artifacts', '--json', '--dry-run']);
  expect(result.status).toBe(0);
  expect(result.json()).toMatchObject({ totalFreedSpace: 0, totalBackedUpSize: 0, totalCleanedItems: 0, wouldBackUpSize: 4 });
  await expect(readFile(join(home, '.mac-cleaner-cli'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(root, 'target/file'), 'utf8')).toBe('data');
});

it('runs the default command as a read-only scan', async () => {
  await writeFile(join(home, '.maccleanerrc'), JSON.stringify({ defaultCategories: ['rust-artifacts'], extraPaths: { projects: [root] } }));
  const result = cli([]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain('Scan Results');
  expect(result.stdout).toContain('1 items');
  expect(await readFile(join(root, 'target/file'), 'utf8')).toBe('data');
});

it.each([
  [['scan', '--live'], '--live has been removed'],
  [['clean'], 'Specify --all or --categories'],
  [['clean', '--all'], 'Use --dry-run to preview cleanup'],
  [['uninstall'], "missing required argument 'path'"],
  [['uninstall', '/Applications/Example.app'], 'Use --dry-run to preview uninstall'],
  [['maintenance', '--timemachine'], 'Use --dry-run to preview maintenance'],
  [['update'], 'Pass --yes to authorize package updates'],
])('exits with an actionable error for %j', (args, message) => {
  const result = cli(args);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(message);
});

it.runIf(process.platform === 'darwin')('previews DNS and purgeable-space maintenance', () => {
  const result = cli(['maintenance', '--dns', '--purgeable', '--dry-run']);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stderr).toContain('[DRY RUN] Would flush DNS cache');
  expect(result.stderr).toContain('[DRY RUN] Would free purgeable space');
});

it('scans and cleans selected repository artifacts through the portable CLI', async () => {
  const scan = cli(['scan', '--root', root, '--category', 'rust-artifacts', '--json'], false);
  expect(scan.status, scan.stderr + scan.stdout).toBe(0);
  expect(scan.json()).toMatchObject({ totalItems: 1 });
  const args = ['clean', '--root', root, '--categories', 'rust-artifacts', '--json'];
  const dryRun = cli([...args, '--dry-run', '--yes'], false);
  expect(dryRun.status, dryRun.stderr + dryRun.stdout).toBe(0);
  expect(dryRun.json()).toMatchObject({ totalCleanedItems: 0, wouldCleanItems: 1 });
  expect(await readFile(join(root, 'target/file'), 'utf8')).toBe('data');
  const applied = cli([...args, '--yes'], false);
  expect(applied.status, applied.stderr + applied.stdout).toBe(0);
  expect(applied.json()).toMatchObject({ totalCleanedItems: 1 });
  await expect(readFile(join(root, 'target/file'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('requires an explicit root and portable categories before cleaning', () => {
  const noRoot = cli(['clean', '--categories', 'rust-artifacts', '--yes', '--json'], false);
  expect(noRoot.status).toBe(1);
  expect(noRoot.json().error.message).toContain('Supply --root');
  const mixed = cli(['clean', '--root', root, '--categories', 'rust-artifacts,trash', '--yes', '--json'], false);
  expect(mixed.status).toBe(1);
  expect(mixed.json().error.message).toContain('Select repository artifacts explicitly');
});

it('maps folder sizes with the portable storage command', async () => {
  await mkdir(join(root, 'smaller'));
  await writeFile(join(root, 'smaller', 'file'), 'a');
  const storage = cli(['storage', root, '--json'], false);
  expect(storage.status, storage.stderr + storage.stdout).toBe(0);
  expect(storage.json()).toMatchObject({
    sizeBasis: 'logical-bytes', partial: false,
    rows: [{ path: join(root, 'target'), bytes: 4 }, { path: join(root, 'smaller'), bytes: 1 }],
  });
});

it('checks a saved plan against fresh targets before any removal', async () => {
  const args = ['clean', '--root', root, '--categories', 'rust-artifacts', '--json'];
  const file = join(home, 'preview.json');
  const preview = cli([...args, '--dry-run', '--save-plan', file]);
  expect(preview.status, preview.stdout + preview.stderr).toBe(0);
  expect(cli([...args, '--dry-run', '--save-plan', file]).status).toBe(1);
  await writeFile(join(root, 'target/file'), 'new data');
  const changed = cli([...args, '--yes', '--apply-plan', file]);
  expect(changed.json().errors[0].error).toContain('PLAN_CHANGED');
  expect(await readFile(join(root, 'target/file'), 'utf8')).toBe('new data');
  const fresh = file + '.new';
  expect(cli([...args, '--dry-run', '--save-plan', fresh]).status).toBe(0);
  expect(cli([...args, '--yes', '--apply-plan', fresh]).json().totalCleanedItems).toBe(1);
}, 30000);

it('describes available cleanup flags on portable hosts', () => {
  const schema = cli(['schema', 'clean', '--json'], false).json();
  expect(schema.command.options.map((o: {flags: string}) => o.flags)).toContain('--apply-plan <file>');
});
