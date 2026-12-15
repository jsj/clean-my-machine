import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, delimiter } from 'node:path';
import { access } from 'node:fs/promises';
import { containsPath, samePath } from '../utils/path-safety.js';

const launch = promisify(execFile);
function exec(command: string, args: string[]) {
  const pending = launch(command, args, {
    timeout: 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' },
  });
  pending.child.stdin?.end();
  return pending;
}
export type Manager = 'winget' | 'scoop' | 'choco' | 'npm' | 'bun' | 'brew';
export interface InstalledPackage { manager: Manager; id: string; version: string; }
export interface Inventory { packages: InstalledPackage[]; managers: Partial<Record<Manager, string>>; errors: Partial<Record<Manager, string>>; }
export type Run = (command: string, args: string[]) => Promise<string>;
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

// PowerShell invokes .ps1/.cmd shims without interpolating package identifiers.
export const run: Run = async (command, args) => {
  if (process.platform !== 'win32') {
    if (command === 'Get-Command') {
      for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
        const path = join(directory, args[0]);
        try { await access(path, 1); return path; } catch { /* Next PATH entry. */ }
      }
      return '';
    }
    return (await exec(command, args)).stdout;
  }
  const invocation = command === 'Get-Command'
    ? `(Get-Command -Name ${quote(args[0] + '.exe')},${quote(args[0] + '.cmd')},${quote(args[0])} -ErrorAction SilentlyContinue | Select-Object -First 1).Source`
    : `& ${[command, ...args].map(quote).join(' ')}`;
  const script = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ProgressPreference='SilentlyContinue'; ${invocation}; if ($LASTEXITCODE) { exit $LASTEXITCODE }`;
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  return stdout.replace(/^\uFEFF/, '');
};

export async function cleanPackageCache(manager: string, apply: boolean, execute: Run = run) {
  if (manager !== 'npm' && manager !== 'pip') throw new Error('Select --manager npm or --manager pip.');
  const primary = (await execute('Get-Command', [manager])).trim();
  const executable = primary || (manager === 'pip' ? (await execute('Get-Command', ['pip3'])).trim() : '');
  if (!executable) throw new Error(`${manager} was not found on PATH.`);
  const lookup = manager === 'npm' ? ['config', 'get', 'cache'] : ['cache', 'dir'];
  const configured = (await execute(executable, lookup)).trim();
  if (!isAbsolute(configured) || /[\r\n]/.test(configured)) throw new Error('The cache path must be an absolute directory.');
  const home = await realpath(homedir());
  const path = await realpath(configured).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!path) return { manager, path: configured, status: 'missing' };
  if (!containsPath(home, path) || samePath(home, path)) throw new Error('The cache must be inside your home directory.');
  if (!(await stat(path)).isDirectory()) throw new Error('The configured cache is not a directory.');
  const args = manager === 'npm'
    ? ['cache', 'clean', '--force', '--cache', path]
    : ['--cache-dir', path, 'cache', 'purge'];
  const log = apply ? await execute(executable, args) : undefined;
  return { manager, path, executable, args, status: apply ? 'completed' : 'planned', log };
}

export function parsePackages(manager: Manager, output: string): InstalledPackage[] {
  const row = (id: string, version: string): InstalledPackage => ({ manager, id, version });
  if (manager === 'brew') {
    const data = JSON.parse(output);
    return [...(data.formulae ?? []).map((p: { name: string; installed: { version: string }[] }) => row(p.name, p.installed.map(v => v.version).join(','))),
      ...(data.casks ?? []).map((p: { token: string; installed: string }) => row(p.token, p.installed))];
  }
  if (manager === 'winget') {
    const data = JSON.parse(output);
    return (data.Sources ?? []).flatMap((source: { Packages?: { PackageIdentifier: string; Version?: string }[] }) =>
      (source.Packages ?? []).map(p => row(p.PackageIdentifier, p.Version ?? 'unknown')));
  }
  if (manager === 'scoop') {
    const data = JSON.parse(output);
    return (data.apps ?? []).map((p: { Name: string; Version: string }) => row(p.Name, p.Version));
  }
  if (manager === 'npm') {
    const data = JSON.parse(output);
    return Object.entries(data.dependencies ?? {}).map(([id, p]) => row(id, (p as { version?: string }).version ?? 'unknown'));
  }
  return output.split(/\r?\n/).flatMap(line => {
    const match = manager === 'choco' ? /^([^|\s]+)\|([^|\s]+)$/.exec(line.trim())
      : /[├└]──\s+((?:@[^/\s]+\/)?[^@\s]+)@([^\s]+)/.exec(line);
    return match ? [row(match[1], match[2])] : [];
  });
}

export async function inventory(execute: Run = run): Promise<Inventory> {
  const result: Inventory = { packages: [], managers: {}, errors: {} };
  for (const manager of (process.platform === 'win32' ? ['winget', 'scoop', 'choco', 'npm', 'bun'] : ['brew', 'npm', 'bun']) as Manager[]) {
    let directory: string | undefined;
    try {
      const executable = (await execute('Get-Command', [manager])).trim();
      if (!executable) continue;
      result.managers[manager] = executable;
      let output: string;
      if (manager === 'winget') {
        directory = await mkdtemp(join(tmpdir(), 'clean-my-machine-inventory-'));
        const file = join(directory, 'packages.json');
        await execute(executable, ['export', '--output', file, '--include-versions', '--disable-interactivity']);
        output = await readFile(file, 'utf8');
      } else {
        const args = { scoop: ['export'], choco: ['list', '--limit-output'], npm: ['list', '--global', '--depth=0', '--json'], bun: ['pm', 'ls', '--global'], brew: ['info', '--installed', '--json=v2'] }[manager];
        output = await execute(executable, args);
      }
      result.packages.push(...parsePackages(manager, output.replace(/^\uFEFF/, '')));
    } catch (error) {
      result.errors[manager] = error instanceof Error ? error.message : String(error);
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }
  return result;
}

export interface UpgradeTask { selector: string; executable: string; args: string[]; }
export function planUpgrades(data: Inventory, selections: string[]): UpgradeTask[] {
  if (!selections.length) throw new Error('Select at least one installed package using --package manager:id.');
  const selected = [...new Set(selections)];
  const globalIds = selected.filter(id => /^(npm|bun):/.test(id)).map(id => id.slice(id.indexOf(':') + 1));
  if (new Set(globalIds).size !== globalIds.length) throw new Error('The same global package is selected through multiple managers; choose one owner.');
  const tasks = selected.map(selector => {
    const matches = data.packages.filter(p => `${p.manager}:${p.id}` === selector);
    if (matches.length !== 1) throw new Error(`Package must resolve to exactly one inventory entry: ${selector}`);
    const p = matches[0];
    const validId = p.manager === 'brew' ? /^[a-zA-Z0-9][a-zA-Z0-9_.+@/-]*$/ :
      /^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9][a-zA-Z0-9_.+-]*$/;
    if (p.id.includes('..') || !validId.test(p.id)) throw new Error(`Unsupported package id: ${p.id}`);
    const executable = data.managers[p.manager];
    if (!executable || data.errors[p.manager]) throw new Error(`Inventory incomplete for ${p.manager}.`);
    const args: Record<Manager, string[]> = {
      winget: ['upgrade', '--id', p.id, '--exact', '--silent', '--disable-interactivity'],
      scoop: ['update', p.id], choco: ['upgrade', p.id, '--yes', '--no-progress'],
      npm: ['update', '--global', p.id], bun: ['update', '--global', p.id], brew: ['upgrade', p.id],
    };
    return { selector, executable, args: args[p.manager] };
  });
  // Never update a runtime through two managers in the same plan.
  for (const runtime of ['node', 'bun']) {
    const related = selected.filter(selector => runtimeFor(selector) === runtime);
    if (related.length > 1) throw new Error(`Multiple ${runtime} owners selected; choose one manager after manual review.`);
    if (related.some(selector => selector.startsWith('npm:') || selector.startsWith('bun:'))) {
      throw new Error(`Runtime ${runtime} must be updated through its installer manager.`);
    }
  }
  return tasks;
}

export function runtimeFor(selector: string): 'node' | 'bun' | undefined {
  const id = selector.slice(selector.indexOf(':') + 1).toLowerCase();
  if (/^node@\d+$/.test(id) || ['node', 'nodejs', 'nodejs-lts', 'nodejs.install', 'nodejs-lts.install', 'openjs.nodejs', 'openjs.nodejs.lts'].includes(id)) return 'node';
  if (['bun', 'oven-sh.bun'].includes(id)) return 'bun';
  return undefined;
}

export interface MaintenanceReport {
  manager: Manager;
  component: 'manager' | 'runtime';
  status: 'planned' | 'unavailable' | 'ambiguous';
  reason?: string;
}

const selfCommands: Partial<Record<Manager, string[]>> = {
  scoop: ['update'], brew: ['update'], npm: ['update', '--global', 'npm'],
};
const selfPackages: Partial<Record<Manager, string>> = {
  winget: 'microsoft.appinstaller', choco: 'chocolatey',
};

function validateInstallers(managers: Manager[], installers: string[]) {
  for (const selector of installers) {
    const runtime = runtimeFor(selector);
    if (!runtime || !managers.includes(runtime === 'node' ? 'npm' : 'bun') || /^(npm|bun):/.test(selector)) {
      throw new Error('--runtime-package requires a matching npm or Bun preset and a verified installer package.');
    }
  }
}

export function planManagerMaintenance(data: Inventory, managers: Manager[], installers: string[] = [], explicit: string[] = []) {
  validateInstallers(managers, installers);
  const reports: MaintenanceReport[] = [];
  const self: UpgradeTask[] = [];
  const selected = new Set([...installers, ...explicit]);
  const selfSelectors = new Set<string>();
  for (const manager of new Set(managers)) {
    if (!['winget', 'scoop', 'choco', 'npm', 'bun', 'brew'].includes(manager)) throw new Error('Unknown manager: ' + manager);
    const executable = data.managers[manager];
    if (!executable || data.errors[manager]) {
      reports.push({ manager, component: 'manager', status: 'unavailable',
        reason: data.errors[manager] ?? 'Manager not detected on this platform.' });
      continue;
    }
    const packages = data.packages.filter(p => p.manager === manager);
    for (const p of packages) selected.add(manager + ':' + p.id);
    const args = selfCommands[manager];
    if (args) {
      if (manager === 'npm') selected.delete('npm:npm');
      self.push({ selector: 'manager:' + manager, executable, args });
      reports.push({ manager, component: 'manager', status: 'planned' });
    } else if (manager !== 'bun') {
      const installer = packages.find(p => p.id.toLowerCase() === selfPackages[manager]);
      if (installer) {
        selfSelectors.add(manager + ':' + installer.id);
        reports.push({ manager, component: 'manager', status: 'planned' });
      } else {
        reports.push({ manager, component: 'manager', status: 'unavailable',
          reason: 'Manager installer missing from inventory. Verify its installation manually.' });
      }
    }
    if (manager === 'npm' || manager === 'bun') {
      const runtime = manager === 'npm' ? 'node' : 'bun';
      const verified = installers.some(selector => runtimeFor(selector) === runtime);
      reports.push(verified ? { manager, component: 'runtime', status: 'planned' } :
        { manager, component: 'runtime', status: 'ambiguous',
          reason: 'Supply --runtime-package manager:id for the verified ' + runtime + ' installer.' });
    }
  }
  const packages = selected.size ? planUpgrades(data, [...selected]) : [];
  const tasks = [...self, ...packages].map(task => ({
    ...task, component: runtimeFor(task.selector) ? 'runtime' :
      selfSelectors.has(task.selector) || task.selector.startsWith('manager:') ? 'manager' : 'package',
  }));
  const priority = ['runtime', 'manager', 'package'];
  tasks.sort((a, b) => priority.indexOf(a.component) - priority.indexOf(b.component));
  return { tasks, reports };
}

export async function executePlan(plan: ReturnType<typeof planManagerMaintenance>, requested: boolean, execute: Run = run) {
  const incomplete = plan.reports.some(report => report.status !== 'planned');
  const executed = requested && !incomplete;
  const results = [];
  let failed = false;
  for (const task of plan.tasks) {
    if (!executed) {
      results.push({ ...task, status: 'planned' });
    } else if (failed) {
      results.push({ ...task, status: 'skipped', reason: 'An earlier upgrade failed.' });
    } else {
      try {
        const log = await execute(task.executable, task.args);
        results.push({ ...task, status: 'completed', log });
      } catch (error) {
        results.push({ ...task, status: 'failed', error: String(error) });
        failed = true;
      }
    }
  }
  return { results, executed, success: !failed && !incomplete, components: plan.reports };
}
