#!/usr/bin/env node

import { registerHeadlessCommands } from './headless/cli.js';
import { isRepoCategory } from './repo-artifacts/rules.js';
import { supportsMacCommands } from './platform.js';
import { cleanupItemSummary, notifyCleanupComplete } from './notifications.js';
import { addClonedWorktree, removeAgentWorktree } from './commands/worktree.js';
import { packageMaintenance } from './commands/packages.js';
import { mapLargestFolders } from './commands/storage.js';
import { Command, InvalidArgumentError, Option } from 'commander';
import { appInstallCommand, cleanCommand, listCategories, maintenanceCommand, scanCommand, uninstallCommand } from './commands/index.js';
import { initConfig, configExists, listBackups, cleanOldBackups, restoreBackup, loadConfig, formatSize } from './utils/index.js';
import { simulatorCleanup, xcodeInventory } from './commands/xcode.js';
import { formatError, isDebugEnabled } from './utils/errors.js';
import { CATEGORIES, type CategoryId, type Ecosystem } from './types.js';
import pkg from '../package.json' with { type: 'json' };

function parseCategoryId(value: string): CategoryId {
  if (!(value in CATEGORIES)) {
    throw new InvalidArgumentError(
      `Unknown category "${value}". Run "clean-my-machine categories" to list valid ids.`
    );
  }
  return value as CategoryId;
}

function parseCategoryIdList(value: string): CategoryId[] {
  return value.split(',').map((id) => parseCategoryId(id.trim()));
}

function appendOption(value: string, previous: string[] = []): string[] { return [...previous, value]; }
function parseEcosystems(value: string): Ecosystem[] {
  return value.split(',').map((part) => {
    const name = part.trim();
    if (!['node', 'rust', 'go'].includes(name)) throw new InvalidArgumentError(`Unknown ecosystem "${name}"`);
    return name as Ecosystem;
  });
}

function handleFatalError(error: unknown): void {
  if (process.argv.includes('--json') || process.argv.includes('--ndjson')) {
    const record = { schemaVersion: 1, type: 'error', error: { message: formatError(error) } };
    process.stdout.write(JSON.stringify(record) + '\n', () => process.exit(1));
    process.exitCode = 1;
    return;
  }
  console.error(`\nError: ${formatError(error)}`);
  if (isDebugEnabled() && error instanceof Error && error.stack) {
    console.error(error.stack);
  } else {
    console.error('Run again with MAC_CLEANER_DEBUG=1 for the full stack trace.');
  }
  process.exit(1);
}

/**
 * Wraps a command action so every failure goes through a single error path.
 */
function action<TArgs extends unknown[]>(
  run: (...args: TArgs) => Promise<unknown>
): (...args: TArgs) => Promise<void> {
  return async (...args: TArgs) => {
    try {
      await run(...args);
    } catch (error) {
      handleFatalError(error);
    }
  };
}

function setupErrorHandlers(): void {
  process.on('unhandledRejection', (reason) => handleFatalError(reason));
  process.on('uncaughtException', (error) => handleFatalError(error));
}

function setupGracefulShutdown(): void {
  const handleExit = (signal: string) => {
    console.log(`\n${signal} received. Exiting...`);
    process.exit(0);
  };

  process.on('SIGINT', () => handleExit('SIGINT'));
  process.on('SIGTERM', () => handleExit('SIGTERM'));
  process.on('SIGQUIT', () => handleExit('SIGQUIT'));
}

setupErrorHandlers();
setupGracefulShutdown();

const program = new Command().enablePositionalOptions();
if (process.argv.includes('--json') || process.argv.includes('--ndjson')) {
  program.configureOutput({ writeErr: () => {} });
  program.exitOverride(error => {
    if (error.exitCode === 0) process.exit(0);
    throw error;
  });
}

program
  .name(pkg.name)
  .description('Developer cleanup and package review for macOS, Windows and Linux')
  .version(pkg.version)
  .option('--json', 'Machine-readable JSON output')
  .option('--ndjson', 'Machine-readable newline-delimited JSON output')
  .option('--root <path>', 'Repository root override (repeatable)', appendOption)
  .option('--include <ecosystems>', 'Add ecosystems (node,rust,go)', parseEcosystems)
  .option('--exclude <pattern>', 'Keep matching repository paths (repeatable)', appendOption)
  .option('--notify', 'Show a macOS notification after successful cleanup')
  .addOption(new Option('--live').hideHelp())
  .option('-d, --dry-run', 'Preview changes')
  .option('--no-progress', 'Disable progress bar');

program
  .command('scan', { isDefault: true })
  .description('Scan for cleanable files (default, read-only)')
  .option('--root <path>', 'Repository root override (repeatable)', appendOption)
  .option('--include <ecosystems>', 'Add ecosystems (node,rust,go)', parseEcosystems)
  .option('--exclude <pattern>', 'Keep matching repository paths (repeatable)', appendOption)
  .addOption(new Option('--live').hideHelp())
  .option('-c, --category <id>', 'Scan a single category', parseCategoryId)
  .option('-v, --verbose', 'Show the largest items in each category')
  .option('--json', 'Output results as JSON (for scripts and integrations)')
  .option('--no-progress', 'Disable progress bar')
  .action(action(async (options) => {
    if (options.live || program.opts().live) throw new Error('--live has been removed. Use scan --verbose for a detailed report.');
    await scanCommand({
      roots: [...(program.opts().root ?? []), ...(options.root ?? [])],
      includeEcosystems: [...(program.opts().include ?? []), ...(options.include ?? [])],
      excludePaths: [...(program.opts().exclude ?? []), ...(options.exclude ?? [])],
      category: options.category,
      verbose: options.verbose,
      json: options.json,
      noProgress: !options.progress || !program.opts().progress,
    });
  }));

program
  .command('clean')
  .option('--save-plan <file>', 'Save a repository preview with --json --dry-run')
  .option('--apply-plan <file>', 'Recheck a saved repository preview with --json --yes')
  .description('Clean explicitly selected categories')
  .option('--root <path>', 'Repository root override (repeatable)', appendOption)
  .option('--include <ecosystems>', 'Add ecosystems (node,rust,go)', parseEcosystems)
  .option('--exclude <pattern>', 'Keep matching repository paths (repeatable)', appendOption)
  .option('--json', 'Output one JSON result; requires --all/--categories and --yes for actual cleanup')
  .option('-a, --all', 'Clean all non-risky categories without selection')
  .option('-c, --categories <ids>', 'Comma-separated category ids to clean (e.g. trash,browser-cache)', parseCategoryIdList)
  .option('-y, --yes', 'Authorize changes')
  .option('-d, --dry-run', 'Show what would be cleaned without deleting')
  .option('--authorize', 'Request local administrator approval if pnpm store removal fails')
  .option('--unsafe', 'Include risky categories (downloads, iOS backups, etc)')
  .option('--no-progress', 'Disable progress bar')
  .action(action(async (options) => {
    if ((options.savePlan !== undefined || options.applyPlan !== undefined) && !options.json) throw new Error('Saved plans require --json.');
    const dryRun = options.dryRun ?? program.opts().dryRun;
    const live = options.live ?? program.opts().live;
    if (!options.json) {
      if (live) throw new Error('--live has been removed. Use scan --verbose for a detailed report.');
      if (!options.all && !options.categories?.length) throw new Error('Specify --all or --categories to select what to clean.');
      if (!dryRun && !options.yes) throw new Error('Use --dry-run to preview cleanup or pass --yes to apply it.');
    }
    if (options.authorize && !dryRun && !process.stdin.isTTY) {
      throw new Error('--authorize requires a local terminal for administrator approval.');
    }
    const result = await cleanCommand({
      savePlan: options.savePlan,
      applyPlan: options.applyPlan,
      authorize: options.authorize,
      json: options.json,
      live,
      roots: [...(program.opts().root ?? []), ...(options.root ?? [])],
      includeEcosystems: [...(program.opts().include ?? []), ...(options.include ?? [])],
      excludePaths: [...(program.opts().exclude ?? []), ...(options.exclude ?? [])],
      all: options.all,
      categories: options.categories,
      yes: options.yes,
      dryRun,
      unsafe: options.unsafe,
      noProgress: !options.progress || !program.opts().progress,
    });
    if (program.opts().notify && !dryRun && result?.totalCleanedItems && result.totalErrors === 0 && !process.exitCode) {
      notifyCleanupComplete(cleanupItemSummary(result.totalCleanedItems));
    }
  }));

program
  .command('update')
  .description('Upgrade Homebrew formulae, standalone Bun, and global npm and Bun packages')
  .option('-y, --yes', 'Authorize package updates')
  .action(action(async (options) => {
    if (!options.yes) {
      throw new Error('Pass --yes to authorize package updates.');
    }
    if (program.opts().dryRun) throw new Error('Package updates do not support --dry-run.');
    await packageMaintenance();
  }));

program
  .command('uninstall')
  .description('Uninstall one application and its related files')
  .argument('<path>', 'Exact installed application bundle path')
  .option('-y, --yes', 'Authorize changes')
  .option('-d, --dry-run', 'Show what would be uninstalled without actually uninstalling')
  .option('--no-progress', 'Disable progress bar')
  .action(action(async (path, options) => {
    const dryRun = options.dryRun ?? program.opts().dryRun;
    if (!dryRun && !options.yes) throw new Error('Use --dry-run to preview uninstall or pass --yes to apply it.');
    await uninstallCommand({
      path,
      yes: options.yes,
      dryRun,
      noProgress: !options.progress || !program.opts().progress,
    });
  }));

program
  .command('maintenance')
  .description('Run maintenance tasks (DNS flush, free purgeable space, Time Machine snapshots)')
  .option('--dns', 'Flush DNS cache')
  .option('--purgeable', 'Free purgeable space')
  .option('--timemachine', 'Delete Time Machine local snapshots')
  .option('-y, --yes', 'Authorize changes')
  .option('-d, --dry-run', 'Show what would be done without changing anything')
  .action(action(async (options) => {
    const dryRun = options.dryRun ?? program.opts().dryRun;
    if ((options.dns || options.purgeable || options.timemachine) && !dryRun && !options.yes) {
      throw new Error('Use --dry-run to preview maintenance or pass --yes to apply it.');
    }
    await maintenanceCommand({
      dns: options.dns,
      purgeable: options.purgeable,
      timemachine: options.timemachine,
      yes: options.yes,
      dryRun,
    });
  }));

const worktree = program.command('worktree').description('Manage Git worktrees');

worktree.command('add')
  .description('Clone the current commit into a linked worktree on the same APFS volume')
  .argument('<path>', 'Path for the new worktree')
  .option('-b, --branch <name>', 'Create a branch in the new worktree')
  .action(action(async (path, options) => addClonedWorktree(path, options.branch)));

worktree.command('remove')
  .description('Preview or remove an eligible older linked worktree')
  .argument('<path>', 'Path from the git-worktrees scan')
  .option('-y, --yes', 'Authorize removal')
  .option('-d, --dry-run', 'Preview removal')
  .action(action(async (path, options) => {
    const dryRun = options.dryRun ?? program.opts().dryRun;
    if (!dryRun && !options.yes) throw new Error('Use --dry-run to preview removal or pass --yes to apply it.');
    await removeAgentWorktree(path, !dryRun, program.opts().notify);
  }));

program.command('storage')
  .description('List the largest immediate folders on one filesystem')
  .argument('<path>', 'Directory to measure')
  .option('--json', 'Output JSON')
  .action(action(async (path, options) => mapLargestFolders(path, options.json)));

const xcode = program.command('xcode').description('Inspect Xcode simulator storage and host swap');

xcode.command('scan')
  .description('List simulator devices, shared runtimes, and host swap')
  .option('--json', 'Output JSON')
  .action(action(async options => xcodeInventory(options.json)));

xcode.command('clean')
  .description('Preview or clean caches, logs, and temporary files for one simulator')
  .argument('<udid>', 'Exact simulator UDID')
  .addOption(new Option('--category <category...>', 'Select categories').choices(['caches', 'logs', 'temporary']))
  .option('--confirm', 'Permanently clear selected files on a shut-down simulator')
  .option('--dry-run', 'Preview cleanup')
  .option('--json', 'Output JSON')
  .action(action(async (udid, options) => simulatorCleanup(udid, {
    ...options, dryRun: options.dryRun ?? program.opts().dryRun, notify: program.opts().notify,
  })));

const app = program
  .command('app')
  .description('Install or update the Mac Cleaner menu bar app');

app
  .command('install')
  .alias('update')
  .description('Download the latest Mac Cleaner app from GitHub, verify it and install it into /Applications')
  .option('--no-open', 'Do not open the app after installing')
  .option('--dir <path>', 'Install into this folder instead of /Applications')
  .action(action(async (options) => {
    await appInstallCommand({ open: options.open, dir: options.dir });
  }));

program
  .command('categories')
  .description('List all available categories')
  .action(() => {
    listCategories();
  });

program
  .command('config')
  .description('Manage configuration')
  .option('--init', 'Create default configuration file')
  .option('--show', 'Show current configuration')
  .action(action(async (options) => {
    if (options.init) {
      const exists = await configExists();
      if (exists) {
        console.log('Configuration file already exists.');
        return;
      }
      const path = await initConfig();
      console.log(`Created configuration file at: ${path}`);
      return;
    }

    if (options.show) {
      const exists = await configExists();
      if (!exists) {
        console.log('No configuration file found. Run "clean-my-machine config --init" to create one.');
        return;
      }
      const config = await loadConfig();
      console.log(JSON.stringify(config, null, 2));
      return;
    }

    console.log('Use --init to create config or --show to display current config.');
  }));

program
  .command('backup')
  .description('Manage backups')
  .option('--list', 'List all backups')
  .option('--restore <dir>', 'Restore a backup back to its original locations')
  .option('--clean', 'Delete old backups permanently (older than 7 days), reclaiming disk space')
  .action(action(async (options) => {
    if (options.list) {
      const backups = await listBackups();
      if (backups.length === 0) {
        console.log('No backups found. Backups only happen when "backupEnabled": true is set in ~/.maccleanerrc');
        return;
      }
      console.log('\nBackups:');
      for (const backup of backups) {
        console.log(`  ${backup.date.toLocaleDateString()} - ${formatSize(backup.size)}`);
        console.log(`    ${backup.path}`);
      }
      console.log('\nRestore with: clean-my-machine backup --restore <path>');
      return;
    }

    if (options.restore) {
      const result = await restoreBackup(options.restore);
      console.log(`Restored ${result.success} items.`);
      if (result.failed > 0) {
        console.log(`Failed: ${result.failed}`);
        for (const error of result.errors) {
          console.log(`  ✗ ${error}`);
        }
        process.exitCode = 1;
      }
      return;
    }

    if (options.clean) {
      const cleaned = await cleanOldBackups();
      console.log(`Cleaned ${cleaned} old backups.`);
      return;
    }

    console.log('Use --list to show backups, --restore <dir> to bring one back, or --clean to remove old ones.');
  }));

function describeCommand(command: Command): object {
  return {
    name: command.name(), aliases: command.aliases(), description: command.description(),
    arguments: command.registeredArguments.map(arg => ({
      name: arg.name(), required: arg.required, variadic: arg.variadic, choices: arg.argChoices,
    })),
    options: command.options.filter(option => !option.hidden).map(option => ({
      flags: option.flags, description: option.description, required: option.mandatory,
      value: option.required ? 'required' : option.optional ? 'optional' : 'none',
      choices: option.argChoices,
    })),
    commands: command.commands.map(describeCommand),
  };
}

program.command('schema [path...]').description('Describe commands and flags as JSON')
  .option('--json', 'Output as JSON')
  .action(action(async (path: string[]) => {
    let target = program;
    for (const name of path) {
      const child = target.commands.find(c => c.name() === name || c.aliases().includes(name));
      if (!child) throw new Error('Unknown command path.');
      target = child;
    }
    console.log(JSON.stringify({ version: 1, command: describeCommand(target) }));
  }));
registerHeadlessCommands(program);
program.hook('preAction', (_parent, command) => {
  const parent = command.parent?.name();
  const shared = parent === 'packages' || parent === 'review';
  const options = command.optsWithGlobals();
  if (options.json && options.ndjson) throw new Error('Choose either --json or --ndjson.');
  if (shared) return;
  if (!supportsMacCommands && !['storage', 'schema'].includes(command.name())) {
    const name = command.name();
    if (parent !== pkg.name || !['scan', 'clean'].includes(name)) {
      throw new Error('Use scan or clean for repository artifacts, or run packages or review.');
    }
    const local = command.opts();
    const categories = name === 'scan' ? [local.category] : local.categories;
    if (!categories?.length || categories.some((id: string | undefined) => !id || !isRepoCategory(id)) || local.all) {
      throw new Error('Select repository artifacts explicitly: node-modules, node-build-artifacts, rust-artifacts or go-artifacts.');
    }
    if (!program.opts().root?.length && !local.root?.length) throw new Error('Supply --root <directory> inside your home directory.');
    if (local.authorize || local.unsafe || program.opts().notify) {
      throw new Error('--authorize, --unsafe and --notify are available only on macOS.');
    }
  }
  if (options.ndjson) throw new Error('Use --ndjson with packages or review.');
  if (options.json) {
    if (!command.options.some(option => option.long === '--json')) throw new Error('This command does not support JSON output.');
    command.setOptionValue('json', true);
  }
});
program.parseAsync().catch(handleFatalError);
