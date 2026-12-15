import { notifyFromManifest } from '@jsjackson/cli-notify';
import { formatSize } from './utils/size.js';

export function notifyCleanupComplete(summary: string, freeSpaceChange?: number): void {
  if (process.platform !== 'darwin') return;
  const message = freeSpaceChange !== undefined && freeSpaceChange > 0
    ? `${summary} · ${formatSize(freeSpaceChange)} more space available`
    : summary;

  try {
    const sender = notifyFromManifest(new URL('../cli-notify.json', import.meta.url), {
      title: 'Cleanup complete',
      message,
      milestone: 'finished',
      override: 'notify',
    });
    sender.unref();
  } catch {
    // Notification Center may be unavailable in a non-GUI session.
  }
}

export function cleanupItemSummary(count: number): string {
  return `Cleaned ${count} ${count === 1 ? 'item' : 'items'}`;
}
