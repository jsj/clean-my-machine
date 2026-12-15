import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { findBrewBinary } from '../scanners/homebrew.js';
import { measureCleanupVolumes, printFreeSpaceChanges } from '../utils/volumes.js';

const read = promisify(execFile);

async function findOnPath(name: string) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const path = join(directory, name);
    try {
      await access(path, constants.X_OK);
      if ((await stat(path)).isFile()) return path;
    } catch {
      continue;
    }
  }
  return undefined;
}

async function packageLocation(executable: string, args: string[]) {
  try {
    const { stdout } = await read(executable, args, { cwd: homedir(), timeout: 5000 });
    const path = stdout.trim();
    return isAbsolute(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

interface PackageTask {
  label: string;
  executable: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

function runPackageTask(task: PackageTask) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(task.executable, task.args, {
      cwd: homedir(),
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...(task.env ?? process.env), NONINTERACTIVE: '1' },
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(signal ?? `exit code ${code}`));
    });
  });
}

export async function packageMaintenance() {
  const [brew, npm, bun] = await Promise.all([
    findOnPath('brew').then(path => path ?? findBrewBinary()),
    findOnPath('npm'),
    findOnPath('bun'),
  ]);
  const tasks: Record<string, PackageTask> = {};
  if (brew) {
    tasks.upgrade = {
      label: 'Upgrade Homebrew formulae (brew upgrade --formula)',
      executable: brew,
      args: ['upgrade', '--formula'],
      env: { ...process.env, HOMEBREW_NO_INSTALL_CLEANUP: '1' },
    };
  }
  if (npm) {
    tasks.npm = {
      label: 'Update global npm packages (npm update --global)',
      executable: npm, args: ['update', '--global'],
    };
  }
  if (bun) {
    const standaloneBun = join(process.env.BUN_INSTALL || join(homedir(), '.bun'), 'bin', 'bun');
    // Homebrew and runtime managers own their own installations.
    if (await realpath(bun).catch(() => undefined) === standaloneBun) {
      tasks.bunRuntime = {
        label: 'Upgrade standalone Bun (bun upgrade)',
        executable: bun, args: ['upgrade'],
      };
    }
    tasks.bun = {
      label: 'Update global Bun packages (bun update --global)',
      executable: bun, args: ['update', '--global'],
    };
  }
  if (!Object.keys(tasks).length) {
    console.log('Homebrew, npm, and Bun were not found.');
    return;
  }

  const locations = await Promise.all([
    brew ? packageLocation(brew, ['--prefix']) : undefined,
    npm ? packageLocation(npm, ['prefix', '--global']) : undefined,
    bun ? packageLocation(bun, ['pm', 'bin', '--global']) : undefined,
  ]);
  const before = await measureCleanupVolumes([], locations.filter(path => path !== undefined));

  for (const task of Object.values(tasks)) {
    console.log(`\n${task.label}`);
    try {
      await runPackageTask(task);
    } catch (error) {
      process.exitCode = 1;
      console.error(`${task.label} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await printFreeSpaceChanges(before);
}
