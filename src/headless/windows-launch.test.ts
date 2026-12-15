import { afterEach, expect, it, vi } from 'vitest';

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: Object.assign(() => {}, { [Symbol.for('nodejs.util.promisify.custom')]: launch }) }));
import { run } from './packages.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('passes the selected Windows executable and arguments as literal PowerShell values', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
  const end = vi.fn();
  launch.mockImplementation(() => Object.assign(Promise.resolve({ stdout: '\uFEFFpackage' }), { child: { stdin: { end } } }));

  expect(await run('Get-Command', ['npm'])).toBe('package');
  expect(launch.mock.calls[0][1][3]).toContain("Get-Command -Name 'npm.exe','npm.cmd','npm'");
  expect(await run("C:\\User's Tools\\npm.cmd", ['cache', 'search;literal'])).toBe('package');
  expect(launch.mock.calls[1][1][3]).toContain("& 'C:\\User''s Tools\\npm.cmd' 'cache' 'search;literal'");
  expect(end).toHaveBeenCalledTimes(2);
});
