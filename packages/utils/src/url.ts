/**
 * Parses a comma-separated list of origins (e.g. from a `TRUSTED_ORIGINS` env
 * var) into a deduped array of normalized origins. Entries that are not http(s) URLs are dropped:
 * `localhost:3000` parses with the scheme `localhost:` and the opaque origin `null`.
 *
 * @param raw - Comma-separated origin list, or undefined/empty
 * @param onInvalid - Optional callback invoked once per invalid entry
 */
export function parseOriginList(
  raw: string | undefined | null,
  onInvalid?: (value: string) => void
): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const origins: string[] = []
  for (const candidate of raw.split(',')) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      onInvalid?.(trimmed)
      continue
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      onInvalid?.(trimmed)
      continue
    }
    if (!seen.has(url.origin)) {
      seen.add(url.origin)
      origins.push(url.origin)
    }
  }
  return origins
}

/**
 * The origin of `value` when it is an http(s) URL with no path, else `undefined`. For a setting
 * that names a host to send to at its root, so a value with a path is refused rather than
 * half-honoured.
 */
export function parseBareOrigin(value: string | undefined | null): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    const isHttp = url.protocol === 'https:' || url.protocol === 'http:'
    return isHttp && url.pathname === '/' && !url.search && !url.hash ? url.origin : undefined
  } catch {
    return undefined
  }
}
