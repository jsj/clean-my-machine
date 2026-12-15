import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { cleanPackageCache, executePlan, inventory, parsePackages, planUpgrades, planManagerMaintenance, type Inventory } from './packages.js';

const data: Inventory = { managers: { npm: 'npm.cmd', scoop: 'scoop.ps1', winget: 'winget.exe', bun: 'bun.exe' }, errors: {}, packages: [
  { manager: 'npm', id: '@scope/tool', version: '1' }, { manager: 'scoop', id: 'nodejs-lts', version: '22' },
  { manager: 'winget', id: 'OpenJS.NodeJS.LTS', version: '22' }, { manager: 'bun', id: 'bun', version: '1' },
] };
describe('Windows package inventory and upgrade safety', () => {
  it('parses manager formats including scoped global packages', () => {
    expect(parsePackages('winget', '{"Sources":[{"Packages":[{"PackageIdentifier":"Oven-sh.Bun","Version":"1"}]}]}')[0].id).toBe('Oven-sh.Bun');
    expect(parsePackages('scoop', '{"apps":[{"Name":"git","Version":"2"}]}')[0].id).toBe('git');
    expect(parsePackages('choco', 'Chocolatey v2\ngit|2\n')).toHaveLength(1);
    expect(parsePackages('npm', '{"dependencies":{"@scope/tool":{"version":"1"}}}')[0].id).toBe('@scope/tool');
    expect(parsePackages('bun', 'C:\\global\n├── @scope/tool@1.2.3\n└── tool@2')[0]).toMatchObject({ id: '@scope/tool', version: '1.2.3' });
  });
  it('plans only exact installed selections and deduplicates them', () => {
    expect(planUpgrades(data, ['npm:@scope/tool', 'npm:@scope/tool'])).toEqual([
      { selector: 'npm:@scope/tool', executable: 'npm.cmd', args: ['update', '--global', '@scope/tool'] },
    ]);
    expect(() => planUpgrades(data, [])).toThrow('Select at least');
    expect(() => planUpgrades(data, ['npm:missing'])).toThrow('exactly one');
  });
  it('rejects ambiguous runtime owners and runtime updates via global package managers', () => {
    expect(() => planUpgrades(data, ['scoop:nodejs-lts', 'winget:OpenJS.NodeJS.LTS'])).toThrow('Multiple node owners');
    expect(() => planUpgrades(data, ['bun:bun'])).toThrow('installer manager');
    expect(() => planUpgrades({ ...data, errors: { scoop: 'failed' } }, ['scoop:nodejs-lts'])).toThrow('incomplete');
  });
  it('expands the Bun preset into separately selected runtime and global tasks', () => {
    const bunData: Inventory = { managers: { winget: 'winget.exe', bun: 'bun.exe' }, errors: {}, packages: [
      { manager: 'winget', id: 'Oven-sh.Bun', version: '1' }, { manager: 'bun', id: '@scope/tool', version: '2' },
    ] };
    expect(planManagerMaintenance(bunData, ['bun']).reports[0].status).toBe('ambiguous');
    const { tasks } = planManagerMaintenance(bunData, ['bun'], ['winget:Oven-sh.Bun']);
    expect(tasks.map(task => task.selector)).toEqual(['winget:Oven-sh.Bun', 'bun:@scope/tool']);
    expect(tasks[1].args).toEqual(['update', '--global', '@scope/tool']);
  });
  it('handles absent managers and reports a detected manager failure without silently trusting it', async () => {
    const calls: string[] = [];
    const result = await inventory(async (command, args) => {
      calls.push(command);
      if (command === 'Get-Command') return args[0] === 'npm' ? 'npm.cmd' : '';
      throw new Error('npm inventory failed');
    });
    expect(result.packages).toEqual([]);
    expect(result.errors.npm).toContain('npm inventory failed');
    expect(calls.filter(c => c !== 'Get-Command')).toEqual(['npm.cmd']);
  });
});

describe('combined manager plans', () => {
  it('deduplicates the installer, npm self-update and explicit globals', () => {
    const packages = [...data.packages, { manager: 'npm' as const, id: 'npm', version: '10' }];
    const plan = planManagerMaintenance({ ...data, packages }, ['npm', 'npm', 'scoop'],
      ['scoop:nodejs-lts'], ['npm:npm', 'npm:@scope/tool']);
    expect(plan.tasks.map(t => t.selector)).toEqual(['scoop:nodejs-lts', 'manager:npm', 'manager:scoop', 'npm:@scope/tool']);
    expect(plan.reports.every(r => r.status === 'planned')).toBe(true);
  });
  it('rejects an unrelated installer even with an explicit package', () => {
    expect(() => planManagerMaintenance(data, [], ['npm:@scope/tool'], ['scoop:nodejs-lts'])).toThrow('--runtime-package');
  });
  it('includes Homebrew and Chocolatey self-updates once alongside their packages', () => {
    const plan = planManagerMaintenance({ managers: { brew: 'brew', choco: 'choco' }, errors: {}, packages: [
      { manager: 'choco', id: 'chocolatey', version: '2' }, { manager: 'brew', id: 'git', version: '2' },
    ] }, ['brew', 'choco']);
    expect(plan.tasks.map(t => t.args)).toEqual([['update'], ['upgrade', 'chocolatey', '--yes', '--no-progress'], ['upgrade', 'git']]);
  });
});

it('blocks all writes when an installer is uncertain and reports failures separately', async () => {
  const calls: string[] = [];
  const execute = async (command: string) => {
    calls.push(command);
    if (command === 'npm.cmd') throw new Error('failed');
    return 'ok';
  };
  const uncertain = await executePlan(planManagerMaintenance(data, ['npm']), true, execute);
  expect(uncertain).toMatchObject({ executed: false, success: false });
  const plan = planManagerMaintenance(data, ['npm'], ['scoop:nodejs-lts']);
  expect((await executePlan(plan, false, execute)).executed).toBe(false);
  expect(calls).toEqual([]);
  const result = await executePlan(plan, true, execute);
  expect(result.results.map(r => r.status)).toEqual(['completed', 'failed', 'skipped']);
  expect(calls).toEqual(['scoop.ps1', 'npm.cmd']);
});

describe('native package cache cleanup', () => {
  it.each([
    ['npm', ['config', 'get', 'cache'], (path: string) => ['cache', 'clean', '--force', '--cache', path]],
    ['pip', ['cache', 'dir'], (path: string) => ['--cache-dir', path, 'cache', 'purge']],
  ] as const)('pins the %s cache path and only applies on request', async (manager, lookup, command) => {
    const fixture = await mkdtemp(join(homedir(), '.cmm-cache-test-'));
    try {
      const path = await realpath(fixture);
      const execute = vi.fn()
        .mockResolvedValueOnce(manager)
        .mockResolvedValueOnce(fixture)
        .mockResolvedValueOnce(manager)
        .mockResolvedValueOnce(fixture)
        .mockResolvedValueOnce('cleared');
      expect(await cleanPackageCache(manager, false, execute)).toMatchObject({ path, status: 'planned' });
      expect(execute.mock.calls).toEqual([['Get-Command', [manager]], [manager, lookup]]);
      expect(await cleanPackageCache(manager, true, execute)).toMatchObject({ path, status: 'completed' });
      expect(execute).toHaveBeenLastCalledWith(manager, command(path));
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('rejects the home directory resolved by a manager', async () => {
    const execute = vi.fn().mockResolvedValueOnce('npm').mockResolvedValueOnce(homedir());
    await expect(cleanPackageCache('npm', true, execute)).rejects.toThrow('inside your home directory');
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
