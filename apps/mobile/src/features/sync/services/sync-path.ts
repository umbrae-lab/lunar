/** Normalizes a relative POSIX path under a sync root and rejects directory traversal. */
export function normalizeSyncPath(input: string): string {
  const replaced = input.replace(/\\/g, '/').trim();
  const segments = replaced.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  for (const segment of segments) {
    if (segment === '..' || segment.includes('\0')) {
      throw new RangeError(`Invalid sync path: ${input}`);
    }
  }
  return segments.join('/');
}

/** Joins path segments into a normalized relative POSIX path without a leading slash. */
export function joinSyncPath(...parts: readonly string[]): string {
  return normalizeSyncPath(parts.filter((part) => part.length > 0).join('/'));
}

/** Encodes each path segment individually for HTTP URLs while keeping `/` separators intact. */
export function encodeSyncUrlPath(relativePath: string): string {
  const normalized = normalizeSyncPath(relativePath);
  if (!normalized) return '';
  return normalized
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** Returns parent directories from shallowest to deepest for a relative file path. */
export function parentSyncDirectories(relativePath: string): readonly string[] {
  const normalized = normalizeSyncPath(relativePath);
  const parts = normalized.split('/');
  if (parts.length <= 1) return [];
  const directories: string[] = [];
  for (let index = 1; index < parts.length; index += 1) {
    directories.push(parts.slice(0, index).join('/'));
  }
  return directories;
}
