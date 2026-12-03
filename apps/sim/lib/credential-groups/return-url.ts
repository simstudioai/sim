/**
 * The closed allowlist of places a connect flow may send someone back to once their account is
 * connected. Only Slack is allowed: `https://slack.com/app_redirect`, any `https://*.slack.com`
 * page, and the `slack://app|open|channel` deep links.
 *
 * The raw string is matched before it is parsed, so parser normalization (percent-decoding,
 * backslash folding, default-port stripping, IDNA) can never turn a rejected spelling into an
 * accepted host. The result is only ever rendered as a link the person clicks, never followed by
 * an automatic redirect.
 */

export const CREDENTIAL_GROUP_RETURN_URL_MAX_LENGTH = 2048

/** Printable ASCII only: no whitespace, control characters, or non-ASCII lookalikes. */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/
const SLACK_WEB_URL =
  /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*slack\.com)(?<rest>[/?#][^\\]*)?$/
const SLACK_APP_URL = /^slack:\/\/(app|open|channel)(\?[^#\\]*)?$/

/** Returns the parsed URL when `raw` is an allowed Slack destination, else `null`. */
export function parseCredentialGroupReturnUrl(raw: string): URL | null {
  if (raw.length === 0 || raw.length > CREDENTIAL_GROUP_RETURN_URL_MAX_LENGTH) return null
  if (!PRINTABLE_ASCII.test(raw) || raw.includes('\\')) return null

  if (raw.startsWith('slack://')) {
    const match = SLACK_APP_URL.exec(raw)
    if (!match) return null
    const url = URL.canParse(raw) ? new URL(raw) : null
    return url && url.protocol === 'slack:' && url.host === match[1] && url.href === raw
      ? url
      : null
  }

  const match = SLACK_WEB_URL.exec(raw)
  if (!match) return null
  const host = match[1]
  if (host === 'slack.com' && !/^\/app_redirect(?:\?|$)/.test(match.groups?.rest ?? '')) {
    return null
  }
  if (!URL.canParse(raw)) return null
  const url = new URL(raw)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname !== host ||
    (host === 'slack.com' && url.pathname !== '/app_redirect')
  ) {
    return null
  }
  return url
}
