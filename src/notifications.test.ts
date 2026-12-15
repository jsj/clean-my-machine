import { ChildProcess } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { notifyFromManifest } from '@jsjackson/cli-notify';
import { cleanupItemSummary, notifyCleanupComplete } from './notifications.js';

vi.mock('@jsjackson/cli-notify', () => ({ notifyFromManifest: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it('sends an opted-in macOS notification with measured reclaimed space', () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  const sender = new ChildProcess();
  const unref = vi.spyOn(sender, 'unref').mockImplementation(() => {});
  vi.mocked(notifyFromManifest).mockReturnValue(sender);
  notifyCleanupComplete(cleanupItemSummary(2), 1024);
  expect(notifyFromManifest).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
    message: 'Cleaned 2 items · 1.0 KB more space available',
  }));
  expect(unref).toHaveBeenCalledOnce();
});

it('keeps cleanup successful if Notification Center is unavailable', () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  vi.mocked(notifyFromManifest).mockImplementation(() => { throw new Error('Unavailable'); });
  expect(() => notifyCleanupComplete(cleanupItemSummary(1), 0)).not.toThrow();
  expect(notifyFromManifest).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ message: 'Cleaned 1 item' }));
});

it('does not send macOS notifications on other platforms', () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
  notifyCleanupComplete('Cleaned 1 item');
  expect(notifyFromManifest).not.toHaveBeenCalled();
});
