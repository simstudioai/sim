/** The product token the connector sends and honors robots.txt groups for. */
export const WEBSITE_CRAWLER_TOKEN = 'SimBot'

interface RobotsRule {
  allow: boolean
  length: number
  matches: (path: string) => boolean
}

/** A site's robots.txt as it applies to this crawler, plus the sitemaps it declares. */
export interface RobotsPolicy {
  allows(path: string): boolean
  sitemaps: string[]
  /** The pause the site asks for between requests, in milliseconds, capped; 0 when none. */
  crawlDelayMs: number
}

/** One `User-agent` group: the crawlers it names, its rules, and its Crawl-delay in seconds. */
interface RobotsGroup {
  agents: string[]
  rules: RobotsRule[]
  delaySeconds?: number
}

/** The longest pause between requests a site's Crawl-delay may impose. */
const MAX_CRAWL_DELAY_MS = 10_000

/**
 * A URL path in one canonical form, so `/%70rivate` and `/private`, or `/café` and `/caf%C3%A9`,
 * compare equal: escapes of unreserved characters are decoded, other escapes uppercased, and
 * non-ASCII characters percent-encoded. Reserved escapes such as `%2F` keep their meaning.
 */
export function normalizePath(value: string): string {
  return value
    .replace(/%([\da-f]{2})/gi, (encoded, hex: string) => {
      const character = String.fromCharCode(Number.parseInt(hex, 16))
      return /[A-Za-z\d\-._~]/.test(character) ? character : encoded.toUpperCase()
    })
    .replace(/[^\x00-\x7f]+/g, (characters) => encodeURIComponent(characters))
}

/**
 * Where a match of `pattern` against the start of `path` ends, or -1: `*` matches any run of
 * characters, and `anchored` requires the match to end where the path does. Each segment between
 * wildcards is found by one forward search from where the last ended, so the cost is linear in
 * the path however a site writes its patterns; a backtracking regular expression is not.
 */
export function matchWildcard(pattern: string, path: string, anchored: boolean): number {
  const segments = pattern.split('*')
  const first = segments[0] ?? ''
  if (!path.startsWith(first)) return -1
  if (segments.length === 1) return !anchored || path.length === first.length ? first.length : -1
  let position = first.length
  for (const segment of segments.slice(1, -1)) {
    const found = path.indexOf(segment, position)
    if (found === -1) return -1
    position = found + segment.length
  }
  const last = segments[segments.length - 1] ?? ''
  if (!anchored) {
    const found = path.indexOf(last, position)
    return found === -1 ? -1 : found + last.length
  }
  return path.length - last.length >= position && path.endsWith(last) ? path.length : -1
}

/** A robots.txt path pattern as a test: `*` matches anything, a final `$` anchors the end. */
function patternMatcher(pattern: string): (path: string) => boolean {
  const anchored = pattern.endsWith('$')
  const body = normalizePath(anchored ? pattern.slice(0, -1) : pattern)
  return (path) => matchWildcard(body, path, anchored) !== -1
}

/**
 * Rules evaluated for every listed page. A larger policy fails the sync rather than being cut
 * short, which could crawl what a dropped rule forbids.
 */
const MAX_ROBOTS_RULES = 1000

/**
 * Parses robots.txt per RFC 9309: the rules of the groups naming this crawler, or of the `*`
 * groups when none does. The longest matching rule decides, and Allow wins a tie.
 */
export function parseRobots(body: string): RobotsPolicy {
  const groups: RobotsGroup[] = []
  const sitemaps: string[] = []
  let current: RobotsGroup | undefined
  let readingAgents = false
  for (const raw of body.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    const separator = line.indexOf(':')
    if (separator < 1) continue
    const field = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (field === 'sitemap') {
      if (value) sitemaps.push(value)
      continue
    }
    if (field === 'user-agent') {
      if (!readingAgents || !current) {
        current = { agents: [], rules: [] }
        groups.push(current)
      }
      // A group names a crawler by its product token; `SimBot/1.0` names SimBot.
      current.agents.push(value.split('/')[0].trim().toLowerCase())
      readingAgents = true
      continue
    }
    readingAgents = false
    if (current && field === 'crawl-delay') {
      const seconds = Number(value)
      if (Number.isFinite(seconds) && seconds > 0) current.delaySeconds = seconds
      continue
    }
    if (!current || (field !== 'allow' && field !== 'disallow')) continue
    if (!value) continue
    current.rules.push({
      allow: field === 'allow',
      /** Precedence counts the path a rule names, not its end anchor. */
      length: normalizePath(value.replace(/\$$/, '')).length,
      matches: patternMatcher(value),
    })
  }
  const token = WEBSITE_CRAWLER_TOKEN.toLowerCase()
  const named = groups.filter((group) => group.agents.includes(token))
  const applied = named.length ? named : groups.filter((group) => group.agents.includes('*'))
  const rules = applied.flatMap((group) => group.rules)
  const delaySeconds = Math.max(0, ...applied.map((group) => group.delaySeconds ?? 0))
  if (rules.length > MAX_ROBOTS_RULES)
    throw new Error(
      `robots.txt applies ${rules.length} rules to this crawler, more than the ${MAX_ROBOTS_RULES} it evaluates`
    )
  return {
    sitemaps,
    crawlDelayMs: Math.min(Math.round(delaySeconds * 1000), MAX_CRAWL_DELAY_MS),
    allows(rawPath) {
      const path = normalizePath(rawPath)
      let decision: RobotsRule | undefined
      for (const rule of rules) {
        if (!rule.matches(path)) continue
        if (
          !decision ||
          rule.length > decision.length ||
          (rule.length === decision.length && rule.allow)
        )
          decision = rule
      }
      return decision?.allow ?? true
    },
  }
}

/** A site without robots.txt allows everything and declares no sitemaps. */
export const ALLOW_ALL_ROBOTS: RobotsPolicy = { sitemaps: [], crawlDelayMs: 0, allows: () => true }
