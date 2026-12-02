/**
 * Why a file-API path is refused, or null when it is acceptable.
 *
 * Paths must be absolute so neither side resolves them against a working directory the other
 * cannot see. NUL cannot cross a syscall, so it would silently truncate the path. `..` segments
 * are refused rather than normalized: the app only ever names canonical paths, so one arriving is
 * a bug or an attempt to reach somewhere the request did not appear to name.
 */
export function sandboxAgentPathError(path: string): string | null {
  if (path.includes('\0')) return 'Path cannot contain a NUL byte'
  if (!path.startsWith('/')) return 'Path must be absolute'
  if (path.split('/').includes('..')) return 'Path cannot contain a ".." segment'
  return null
}
