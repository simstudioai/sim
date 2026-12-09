/** Context root P6 EPPM deploys its web services under unless an administrator changed it. */
const DEFAULT_CONTEXT_ROOT = '/p6ws'
/** `URL` also accepts `https:/host` and `https:host`; only the full authority form is read reliably below. */
const HTTPS_AUTHORITY = /^https:\/\/[^/]/i
const PATH_SEGMENT = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$/
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/
const MAX_DATABASE_NAME_LENGTH = 128

/**
 * Normalizes a P6 EPPM web services URL to `https://host[:port]/<context root>`,
 * the base every REST path (`/restapi/...`) is appended to. A bare host gets the
 * default `/p6ws` root and a pasted `/restapi` suffix is dropped. Credentials,
 * query strings, fragments, and dot or encoded path segments are refused, since
 * the stored URL later receives the user's password.
 */
export function normalizeOracleP6BaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!HTTPS_AUTHORITY.test(trimmed) || trimmed.includes('\\') || trimmed.includes('%')) {
    throw new Error('Enter the HTTPS URL of your P6 EPPM web services')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Enter the HTTPS URL of your P6 EPPM web services')
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('The P6 URL must use https')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('The P6 URL must not include credentials, a query string, or a fragment')
  }

  // Read the path from the raw input: `URL` silently resolves `.` and `..` segments.
  const authorityAndPath = trimmed.replace(/^https:\/\//i, '')
  const pathStart = authorityAndPath.indexOf('/')
  const rawPath = pathStart === -1 ? '' : authorityAndPath.slice(pathStart)
  const segments = rawPath.split('/').filter(Boolean)
  if (!segments.every((segment) => PATH_SEGMENT.test(segment))) {
    throw new Error('The P6 URL path may contain only plain path segments')
  }
  if (segments.at(-1)?.toLowerCase() === 'restapi') segments.pop()

  const contextRoot = segments.length > 0 ? `/${segments.join('/')}` : DEFAULT_CONTEXT_ROOT
  return `https://${parsed.host}${contextRoot}`
}

/** Trims a P6 database name and refuses empty, oversized, or control-character values. */
export function normalizeOracleP6DatabaseName(rawName: string): string {
  const name = rawName.trim()
  if (!name || name.length > MAX_DATABASE_NAME_LENGTH || CONTROL_CHARACTER.test(name)) {
    throw new Error('Enter the P6 database name')
  }
  return name
}
