import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { scanCommand, listCategories } from './scan.js';
import { checkXcodeUpdate } from './xcode-updates.js';
import * as scanners from '../scanners/index.js';

vi.mock('./xcode-updates.js', () => ({ checkXcodeUpdate: vi.fn(async () => undefined) }));

vi.mock('../scanners/index.js', () => ({
  runAllScans: vi.fn(),
  runScans: vi.fn(),
  getAllScanners: vi.fn(() => [{ category: { id: 'trash', name: 'Trash' } }]),
  getScanner: vi.fn(),
}));

describe('scan command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  describe('scanCommand', () => {
    it('should run all scans by default', async () => {
      vi.mocked(scanners.runAllScans).mockResolvedValue({
        results: [
          {
            category: {
              id: 'trash',
              name: 'Trash',
              group: 'Storage',
              description: 'Trash',
              safetyLevel: 'safe',
            },
            items: [{ path: '/test', size: 1000, name: 'test', isDirectory: false }],
            totalSize: 1000,
          },
        ],
        totalSize: 1000,
        totalItems: 1,
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const result = await scanCommand({});

      expect(scanners.runAllScans).toHaveBeenCalled();
      expect(result.totalSize).toBe(1000);

      consoleSpy.mockRestore();
    });

    it('includes the Xcode update in machine-readable scan output', async () => {
      vi.mocked(scanners.runAllScans).mockResolvedValue({ results: [], totalSize: 0, totalItems: 0 });
      const update = {
        installed: '27.3 beta 2 (27C5035i)',
        status: 'update-available',
        available: '27.3 RC 1 (27C47)',
        url: 'https://developer.apple.com/download/',
      } as const;
      vi.mocked(checkXcodeUpdate).mockResolvedValueOnce(update);
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await scanCommand({ json: true });

      expect(JSON.parse(consoleSpy.mock.calls[0][0]).xcode).toEqual(update);
    });

    it('should run specific category scan', async () => {
      vi.mocked(scanners.runScans).mockResolvedValue({
        results: [
          {
            category: {
              id: 'trash',
              name: 'Trash',
              group: 'Storage',
              description: 'Trash',
              safetyLevel: 'safe',
            },
            items: [],
            totalSize: 0,
          },
        ],
        totalSize: 0,
        totalItems: 0,
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await scanCommand({ category: 'trash' });

      expect(scanners.runScans).toHaveBeenCalledWith(['trash'], expect.any(Object));

      consoleSpy.mockRestore();
    });

    it('should output valid JSON with --json', async () => {
      vi.mocked(scanners.runAllScans).mockResolvedValue({
        results: [
          {
            category: {
              id: 'trash',
              name: 'Trash',
              group: 'Storage',
              description: 'Trash',
              safetyLevel: 'safe',
            },
            items: [{ path: '/test', size: 1000, name: 'test', isDirectory: false }],
            totalSize: 1000,
          },
          {
            category: {
              id: 'homebrew',
              name: 'Homebrew Cache',
              group: 'Development',
              description: 'Homebrew',
              safetyLevel: 'safe',
            },
            items: [],
            totalSize: 0,
          },
        ],
        totalSize: 1000,
        totalItems: 1,
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await scanCommand({ json: true });

      expect(consoleSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(consoleSpy.mock.calls[0][0]);
      expect(parsed.totalSize).toBe(1000);
      expect(parsed.totalItems).toBe(1);
      // Empty categories are omitted; item paths only appear with --verbose
      expect(parsed.categories).toHaveLength(1);
      expect(parsed.categories[0]).toMatchObject({
        id: 'trash',
        safetyLevel: 'safe',
        totalSize: 1000,
        itemCount: 1,
      });
      expect(parsed.categories[0].items).toBeUndefined();

      consoleSpy.mockRestore();
    });

    it('should include item paths in JSON with --verbose', async () => {
      vi.mocked(scanners.runAllScans).mockResolvedValue({
        results: [
          {
            category: {
              id: 'trash',
              name: 'Trash',
              group: 'Storage',
              description: 'Trash',
              safetyLevel: 'safe',
            },
            items: [{ path: '/test', size: 1000, name: 'test', isDirectory: false }],
            totalSize: 1000,
          },
        ],
        totalSize: 1000,
        totalItems: 1,
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await scanCommand({ json: true, verbose: true });

      const parsed = JSON.parse(consoleSpy.mock.calls[0][0]);
      expect(parsed.categories[0].items).toEqual([{ path: '/test', size: 1000 }]);

      consoleSpy.mockRestore();
    });

    it('should report failed scanners in JSON output and exit code', async () => {
      vi.mocked(scanners.runAllScans).mockResolvedValue({
        results: [
          {
            category: {
              id: 'trash',
              name: 'Trash',
              group: 'Storage',
              description: 'Trash',
              safetyLevel: 'safe',
            },
            items: [],
            totalSize: 0,
            error: 'Scan failed: EPERM: operation not permitted',
          },
        ],
        totalSize: 0,
        totalItems: 0,
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await scanCommand({ json: true });

      const parsed = JSON.parse(consoleSpy.mock.calls[0][0]);
      expect(parsed.errors).toEqual([
        { id: 'trash', error: 'Scan failed: EPERM: operation not permitted' },
      ]);
      expect(process.exitCode).toBe(1);

      consoleSpy.mockRestore();
    });

    it('should print failed scanners in human-readable output', async () => {
      vi.mocked(scanners.runAllScans).mockResolvedValue({
        results: [
          {
            category: {
              id: 'trash',
              name: 'Trash',
              group: 'Storage',
              description: 'Trash',
              safetyLevel: 'safe',
            },
            items: [],
            totalSize: 0,
            error: 'Scan failed: EPERM: operation not permitted',
          },
        ],
        totalSize: 0,
        totalItems: 0,
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await scanCommand({});

      const output = consoleSpy.mock.calls.flat().join('\n');
      expect(output).toContain('Trash');
      expect(output).toContain('EPERM: operation not permitted');
      expect(output).toContain('MAC_CLEANER_DEBUG=1');
      expect(process.exitCode).toBe(1);

      consoleSpy.mockRestore();
    });

    it('should leave the exit code untouched when all scans succeed', async () => {
      vi.mocked(scanners.runAllScans).mockResolvedValue({
        results: [],
        totalSize: 0,
        totalItems: 0,
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await scanCommand({});

      expect(process.exitCode).toBeUndefined();

      consoleSpy.mockRestore();
    });
  });

  describe('listCategories', () => {
    it('should list all categories', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      listCategories();

      expect(consoleSpy).toHaveBeenCalled();
      const output = consoleSpy.mock.calls.flat().join('\n');
      expect(output).toContain('Available Categories');

      consoleSpy.mockRestore();
    });
  });
});

