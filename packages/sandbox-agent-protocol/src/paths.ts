import { posix } from 'node:path'

/**
 * Why an absolute path is refused, or null when it is acceptable. Used for a process's `cwd` and
 * CLI artifacts, and for every absolute file-API path.
 *
 * Paths must be absolute so neither side resolves them against a working directory the other
 * cannot see. NUL cannot cross a syscall, so it would silently truncate the path. `..` segments
 * are refused rather than normalized: the app normalizes every absolute path it sends, so one
 * arriving is a bug or an attempt to reach somewhere the request did not appear to name.
 */
export function sandboxAgentPathError(path: string): string | null {
  if (path.includes('\0')) return 'Path cannot contain a NUL byte'
  if (!path.startsWith('/')) return 'Path must be absolute'
  if (path.split('/').includes('..')) return 'Path cannot contain a ".." segment'
  return null
}

/**
 * Why a file-API path is refused, or null when it is acceptable. As on E2B's `envd`, a relative
 * path names a location under the home directory of the identity the agent runs file operations
 * as, and is resolved there by {@link resolveSandboxAgentFilePath}. An absolute path follows
 * {@link sandboxAgentPathError}. A relative path must stay strictly below the home once
 * normalized: one naming the home itself (empty, `.`, `sub/..`) would let a delete remove the
 * whole home, and one climbing out of it names a place the request did not appear to name.
 */
export function sandboxAgentFilePathError(path: string): string | null {
  if (path.startsWith('/')) return sandboxAgentPathError(path)
  if (path.includes('\0')) return 'Path cannot contain a NUL byte'
  // `normalize` collapses repeated slashes, so at most one trailing slash remains.
  const normalized = posix.normalize(path)
  const trimmed = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
  return trimmed === '.' || trimmed === '..' || trimmed.startsWith('../')
    ? 'Path must name something below the home directory'
    : null
}

/**
 * Resolves a file-API path accepted by {@link sandboxAgentFilePathError} to an absolute one: a
 * relative path is joined to `home` (normalizing any `..`), as `envd` joins it to the user's home.
 */
export function resolveSandboxAgentFilePath(path: string, home: string): string {
  return path.startsWith('/') ? path : posix.join(home, path)
}
