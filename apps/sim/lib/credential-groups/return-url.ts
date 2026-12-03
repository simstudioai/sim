/**
 * The closed allowlist of places a connect flow may send someone back to once their account is
 * connected. Only three Slack shapes are allowed:
 * - `https://slack.com/app_redirect?…` with only `app`, `team` and `channel` query parameters
 * - `slack://open` with no query
 * - `slack://app?team=T…&id=A…` with exactly those two parameters
 *
 * The raw string is matched before it is parsed, so parser normalization (percent-decoding,
 * backslash folding, default-port stripping, IDNA) can never turn a rejected spelling into an
 * accepted one. The result is only ever rendered as a link the person clicks, never followed by
 * an automatic redirect.
 */

const CREDENTIAL_GROUP_RETURN_URL_MAX_LENGTH = 2048

/**
 * The longest `return` query value a route accepts at all. Anything over
 * {@link CREDENTIAL_GROUP_RETURN_URL_MAX_LENGTH} is then ignored rather than refused, so an
 * oversized value never turns a connect link into an error page.
 */
export const CREDENTIAL_GROUP_RETURN_QUERY_MAX_LENGTH = 8192

const SLACK_ID = '[A-Z0-9]{1,32}'
const SLACK_APP_REDIRECT = /^https:\/\/slack\.com\/app_redirect\?(?<query>[A-Za-z0-9=&]+)$/
const SLACK_APP_REDIRECT_PARAMS = new Set(['app', 'team', 'channel'])
const SLACK_APP_REDIRECT_PARAM = new RegExp(`^(?<key>[a-z]+)=${SLACK_ID}$`)
const SLACK_OPEN = 'slack://open'
const SLACK_APP = new RegExp(`^slack://app\\?team=T${SLACK_ID}&id=A${SLACK_ID}$`)

function isSlackAppRedirect(raw: string): boolean {
  const query = SLACK_APP_REDIRECT.exec(raw)?.groups?.query
  if (!query) return false
  const seen = new Set<string>()
  for (const pair of query.split('&')) {
    const key = SLACK_APP_REDIRECT_PARAM.exec(pair)?.groups?.key
    if (!key || !SLACK_APP_REDIRECT_PARAMS.has(key) || seen.has(key)) return false
    seen.add(key)
  }
  return seen.has('app') || seen.has('channel')
}

/** The keyword a stable connect URL's `return` query may carry, set by the Credential block. */
export const CREDENTIAL_GROUP_SLACK_RETURN_KEYWORD = 'slack'

/**
 * Where a stable connect URL's `return` query sends the person back to. Workflows hold no Slack
 * team or app ID, so only the keyword `slack` is honoured, as the Slack app's generic deep link;
 * any URL in that query is ignored, so a crafted connect link cannot name a destination. URLs
 * the server itself put on an enrollment link go through {@link parseCredentialGroupReturnUrl}.
 */
export function resolveCredentialGroupConnectReturnUrl(
  raw: string | undefined
): string | undefined {
  return raw === CREDENTIAL_GROUP_SLACK_RETURN_KEYWORD ? SLACK_OPEN : undefined
}

/** Returns the parsed URL when `raw` is an allowed Slack destination, else `null`. */
export function parseCredentialGroupReturnUrl(raw: string): URL | null {
  if (raw.length === 0 || raw.length > CREDENTIAL_GROUP_RETURN_URL_MAX_LENGTH) return null
  if (raw !== SLACK_OPEN && !SLACK_APP.test(raw) && !isSlackAppRedirect(raw)) return null
  if (!URL.canParse(raw)) return null
  const url = new URL(raw)
  return url.href === raw ? url : null
}
