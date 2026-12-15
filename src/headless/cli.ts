import { Command } from 'commander';
import { cleanPackageCache, inventory, executePlan, runtimeFor, planManagerMaintenance, type Manager } from './packages.js';
import { cacheFindings, reviewWorktrees } from './review.js';

interface OutputOptions { json?: boolean; ndjson?: boolean; }
export function emitRecords(kind: string, records: unknown[], options: OutputOptions, extra = {}) {
  if (options.json && options.ndjson) throw new Error('Choose either --json or --ndjson.');
  if (options.ndjson) {
    for (const record of records) console.log(JSON.stringify({ schemaVersion: 1, type: kind, data: record }));
    console.log(JSON.stringify({ schemaVersion: 1, type: 'completion', command: kind, count: records.length, ...extra }));
  } else console.log(JSON.stringify({ schemaVersion: 1, type: kind, records, ...extra }, null, options.json ? 2 : undefined));
}
const append = (value: string, previous: string[] = []) => [...previous, value];
const output = (command: Command) => command.option('--json', 'Output a JSON document').option('--ndjson', 'Output typed newline-delimited JSON records');
function supportedPlatform() { if (!['darwin', 'win32', 'linux'].includes(process.platform)) throw new Error('This command supports macOS, Windows and Linux.'); }

export function registerHeadlessCommands(program: Command) {
  const emit = (kind: string, records: unknown[], options: OutputOptions, extra = {}) =>
    emitRecords(kind, records, { json: options.json ?? program.opts().json, ndjson: options.ndjson ?? program.opts().ndjson }, extra);
  const packages = program.command('packages').description('Headless package inventory and explicit selected upgrades');
  output(packages.command('inventory')).action(async options => {
    supportedPlatform();
    const data = await inventory();
    emit('package', data.packages, options, { managers: data.managers, errors: data.errors });
    if (Object.keys(data.errors).length) process.exitCode = 1;
  });
  output(packages.command('upgrade').option('--package <manager:id>', 'Exact installed package selector (repeatable)', append)
    .option('--manager <name>', 'Select manager self-maintenance and its installed packages (repeatable)', append)
    .option('--bun', 'Select the Bun runtime and all installed Bun globals (no project dependencies)')
    .option('--runtime-package <manager:id>', 'Verified runtime installer selector (repeatable)', append)
    .option('--yes', 'Execute the explicit plan').option('--dry-run', 'Preview only'))
    .action(async options => {
      supportedPlatform();
      if (!options.package?.length && !options.bun && !options.manager?.length) throw new Error('Supply --package manager:id from packages inventory.');
      const data = await inventory();
      const presetManagers = [...(options.manager ?? []), ...(options.bun ? ['bun'] : [])] as Manager[];
      const plan = planManagerMaintenance(data, presetManagers, options.runtimePackage, options.package);
      const requested = Boolean(options.yes && !options.dryRun && !program.opts().dryRun);
      const { results, ...summary } = await executePlan(plan, requested);
      if (!summary.success) process.exitCode = 1;
      emit(summary.executed ? 'upgrade' : 'plan', results, options, summary);
    });
  output(packages.command('cache-clean').description('Clear the selected npm or pip download cache')
    .requiredOption('--manager <name>', 'Select npm or pip')
    .option('--yes', 'Apply cleanup').option('--dry-run', 'Preview only'))
    .action(async options => {
      supportedPlatform();
      const dryRun = !options.yes || !!options.dryRun || !!program.opts().dryRun;
      const result = await cleanPackageCache(options.manager, !dryRun);
      emit('cache-cleanup', [result], options, { dryRun });
    });
  output(packages.command('runtimes')).action(async options => {
    supportedPlatform();
    const data = await inventory();
    // Inventory is evidence of an installed candidate, not proof of active runtime ownership.
    emit('runtime', ['node', 'bun'].map(runtime => ({ runtime,
      candidates: data.packages.filter(p => runtimeFor(`${p.manager}:${p.id}`) === runtime),
      ownership: 'requires-review', instruction: 'Verify installer ownership, then select exactly one manager:id with packages upgrade.' })), options, { errors: data.errors });
    if (Object.keys(data.errors).length) process.exitCode = 1;
  });
  const review = program.command('review').description('Read-only developer caches and Git worktrees');
  output(review.command('caches').option('--dry-run', 'Read-only scan (always enabled)')).action(async options => {
    supportedPlatform(); const records = await cacheFindings();
    emit('finding', records, options, { dryRun: true });
    if (records.some(record => 'error' in record)) process.exitCode = 1;
  });
  output(review.command('worktrees').option('--root <path>', 'Repository root (repeatable)', append)).action(async options => {
    supportedPlatform();
    const roots = [...(program.opts().root ?? []), ...(options.root ?? [])];
    const records = await reviewWorktrees(roots);
    emit('worktree', records, options, { readOnly: true });
    if (records.some(record => 'error' in record)) process.exitCode = 1;
  });
}
