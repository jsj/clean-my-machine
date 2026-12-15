import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: run }));
import { checkXcodeUpdate } from './xcode-updates.js';

function release(number: string, build: string, order: number, channel: { release?: boolean; beta?: number; rc?: number }, url?: string) {
  return { _versionOrder: order, version: { number, build, release: channel }, links: { download: { url } } };
}

beforeEach(() => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  vi.stubEnv('DEVELOPER_DIR', '/Applications/Xcode.app/Contents/Developer');
  run.mockReset().mockImplementation((_command, _args, _options, callback) => callback(null, { stdout: 'CURRENT\n' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('keeps stable installations on stable Xcode and validates the download URL', async () => {
  const catalog = [
    release('27.0', 'BETA', 3, { beta: 1 }),
    release('26.1', 'UPDATE', 2, { release: true }, 'https://example.com/xcode'),
    release('26.0', 'CURRENT', 1, { release: true }),
  ];
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(catalog)));
  expect(await checkXcodeUpdate()).toEqual({
    installed: '26.0 (CURRENT)', status: 'update-available', available: '26.1 (UPDATE)',
    url: 'https://developer.apple.com/download/',
  });
});

it('offers a newer prerelease to a beta installation', async () => {
  const url = 'https://download.developer.apple.com/example';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([
    release('27', 'CURRENT', 1, { beta: 2 }),
    release('27', 'UPDATE', 2, { rc: 1 }, url),
  ])));
  expect(await checkXcodeUpdate()).toMatchObject({ installed: '27 beta 2 (CURRENT)', available: '27 RC 1 (UPDATE)', url });
});

it('reports a current build and degrades gracefully when the catalog fails', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([release('26', 'CURRENT', 1, { release: true })]))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json([]))
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  expect(await checkXcodeUpdate()).toMatchObject({ status: 'current' });
  for (let i = 0; i < 3; i++) expect(await checkXcodeUpdate()).toEqual({ installed: 'CURRENT', status: 'unavailable' });
});

it('skips the catalog when the installed build cannot be read', async () => {
  vi.stubEnv('DEVELOPER_DIR', undefined);
  run.mockImplementationOnce((_command, _args, _options, callback) => callback(new Error('No Xcode')));
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(await checkXcodeUpdate()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});
