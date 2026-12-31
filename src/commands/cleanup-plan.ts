import { readFile, writeFile } from 'node:fs/promises';
import type { ScanResult } from '../types.js';

// Saved paths never become cleanup inputs. Compare with a fresh, independently authorized scan.
export function planSnapshot(results: ScanResult[], backupEnabled: boolean): string {
  const categories = results.map(({ category, items, context, error, skipped, warnings }) => {
    if (error || skipped || warnings?.length || !context?.complete) throw new Error('PLAN_INCOMPLETE_SCAN');
    const targets = items.map(item => {
      const identity = context.evidence[item.path];
      if (!identity) throw new Error('PLAN_MISSING_IDENTITY');
      return { path: item.path, identity, size: item.size, files: item.fileCount, newest: item.newestEntryModifiedAt };
    }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    return { category: category.id, policy: context.repoPolicy, targets };
  });
  return JSON.stringify({ version: 1, backupEnabled, categories }, null, 2) + '\n';
}

export async function verifyPlan(file: string, expected: string) {
  if (await readFile(file, 'utf8') !== expected) throw new Error('PLAN_CHANGED: preview again before applying');
}

export async function savePlan(file: string, snapshot: string) {
  await writeFile(file, snapshot, { flag: 'wx', mode: 0o600 });
}
