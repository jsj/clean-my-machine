import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { formatSize } from '../utils/size.js';
import { availableBytes } from '../utils/volumes.js';

const du = promisify(execFile);

function displayPath(path: string) {
  return path.replace(/[\p{Cc}\p{Cf}]/gu, char => JSON.stringify(char).slice(1, -1).replace(char, '�'));
}

async function folderSizes(path: string, dev: number) {
  const entries = await readdir(path, { withFileTypes: true });
  const folders = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
    const child = join(path, entry.name);
    const info = await stat(child).catch(() => undefined);
    return info?.dev === dev ? child : undefined;
  }));
  const allowed = new Set(folders.filter(folder => folder !== undefined));
  let partial = false;
  const output = await du('/usr/bin/du', ['-k', '-x', '-d', '1', path], {
    timeout: 90000,
    maxBuffer: 8 * 1024 * 1024,
  }).then(result => result.stdout).catch((error: { stdout?: string }) => {
    partial = true;
    return error.stdout ?? '';
  });
  const rows = output.split('\n').flatMap(line => {
    const match = /^(\d+)\t(.+)$/.exec(line);
    if (!match || !allowed.delete(match[2])) return [];
    return [{ path: match[2], bytes: Number(match[1]) * 1024 }];
  });
  rows.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  return { rows, partial: partial || allowed.size > 0 };
}

export async function mapLargestFolders(directory: string, json = false): Promise<void> {
  const path = resolve(directory);
  const { dev } = await stat(path);
  const [result, freeBytes] = await Promise.all([
    folderSizes(path, dev),
    availableBytes(path).catch(() => undefined),
  ]);
  if (json) {
    console.log(JSON.stringify({ path, freeBytes, ...result }, null, 2));
  } else {
    console.log(`${displayPath(path)}${freeBytes === undefined ? '' : ` · ${formatSize(freeBytes)} available`}`);
    for (const row of result.rows) {
      console.log(`${formatSize(row.bytes).padStart(10)}  ${displayPath(row.path)}`);
    }
    if (result.partial) console.error('Some folder sizes could not be measured.');
  }
  if (result.partial) process.exitCode = 1;
}
