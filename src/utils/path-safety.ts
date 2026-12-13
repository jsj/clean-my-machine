import { isAbsolute, relative, resolve, sep } from 'node:path';

/** Component-aware native path containment; Windows path comparisons ignore case. */
export function containsPath(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}
export function samePath(left: string, right: string): boolean {
  return relative(resolve(left), resolve(right)) === '';
}

export const windowsSystemPaths = process.platform === 'win32' ? [
  process.env.SystemRoot ?? 'C:\\Windows',
  process.env.ProgramFiles ?? 'C:\\Program Files',
  process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
  process.env.ProgramData ?? 'C:\\ProgramData',
] : [];
