import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

interface CatalogRelease {
  _versionOrder: number;
  version: {
    build: string;
    number: string;
    release: { release?: boolean; beta?: number; rc?: number };
  };
  links?: { download?: { url?: string } };
}

function releaseLabel({ version }: CatalogRelease): string {
  const { beta, rc } = version.release;
  const suffix = beta ? ` beta ${beta}` : rc ? ` RC ${rc}` : '';
  return `${version.number}${suffix} (${version.build})`;
}

export async function checkXcodeUpdate() {
  if (process.platform !== 'darwin') return;

  let build: string;
  try {
    const developerDir = process.env.DEVELOPER_DIR ||
      (await run('/usr/bin/xcode-select', ['-p'], { timeout: 1000 })).stdout.trim();
    const contents = developerDir.endsWith('.app') ? resolve(developerDir, 'Contents') : resolve(developerDir, '..');
    build = (await run('/usr/bin/plutil', [
      '-extract', 'ProductBuildVersion', 'raw', '-o', '-', resolve(contents, 'version.plist'),
    ], { timeout: 1000 })).stdout.trim();
  } catch {
    return;
  }

  try {
    const response = await fetch('https://xcodereleases.com/data.json', { signal: AbortSignal.timeout(2500) });
    if (!response.ok) return { installed: build, status: 'unavailable' as const };

    const catalog: CatalogRelease[] = await response.json();
    const current = catalog.find(({ version }) => version.build === build);
    if (!current) return { installed: build, status: 'unavailable' as const };

    const stable = current.version.release.release === true;
    const eligible = catalog.filter(({ version: { release } }) =>
      release.release === true || (!stable && (release.beta || release.rc)));
    eligible.sort((a, b) => b._versionOrder - a._versionOrder);
    const latest = eligible[0];

    const installed = releaseLabel(current);
    if (!latest || latest._versionOrder <= current._versionOrder) {
      return { installed, status: 'current' as const };
    }

    const download = latest.links?.download?.url;
    const url = download?.startsWith('https://download.developer.apple.com/')
      ? download
      : 'https://developer.apple.com/download/';
    return {
      installed,
      status: 'update-available' as const,
      available: releaseLabel(latest),
      url,
    };
  } catch {
    return { installed: build, status: 'unavailable' as const };
  }
}
