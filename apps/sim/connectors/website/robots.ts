import { escapeRegExp } from '@sim/utils/string'

/** The product token the connector sends and honors robots.txt groups for. */
export const WEBSITE_CRAWLER_TOKEN = 'SimBot'

interface RobotsRule {
  allow: boolean
  pattern: string
  matcher: RegExp
}

/** A site's robots.txt as it applies to this crawler, plus the sitemaps it declares. */
export interface RobotsPolicy {
  allows(path: string): boolean
  sitemaps: string[]
}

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

/** A path pattern as regular expression source, where `*` matches any run of characters. */
export function wildcardSource(pattern: string): string {
  return pattern.split('*').map(escapeRegExp).join('.*')
}

/** A robots.txt path pattern as a regular expression: `*` matches anything, a final `$` anchors. */
function patternMatcher(pattern: string): RegExp {
  const anchored = pattern.endsWith('$')
  return new RegExp(
    `^${wildcardSource(normalizePath(anchored ? pattern.slice(0, -1) : pattern))}${anchored ? '$' : ''}`
  )
}

/**
 * Parses robots.txt per RFC 9309: the rules of the groups naming this crawler, or of the `*`
 * groups when none does. The longest matching rule decides, and Allow wins a tie.
 */
export function parseRobots(body: string): RobotsPolicy {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = []
  const sitemaps: string[] = []
  let current: { agents: string[]; rules: RobotsRule[] } | undefined
  let readingAgents = false
  for (const raw of body.split(/\r?\n/)) {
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
      current.agents.push(value.toLowerCase())
      readingAgents = true
      continue
    }
    readingAgents = false
    if (!current || (field !== 'allow' && field !== 'disallow')) continue
    if (!value) continue
    current.rules.push({
      allow: field === 'allow',
      pattern: value,
      matcher: patternMatcher(value),
    })
  }
  const token = WEBSITE_CRAWLER_TOKEN.toLowerCase()
  const named = groups.filter((group) => group.agents.includes(token))
  const rules = (
    named.length ? named : groups.filter((group) => group.agents.includes('*'))
  ).flatMap((group) => group.rules)
  return {
    sitemaps,
    allows(rawPath) {
      const path = normalizePath(rawPath)
      let decision: RobotsRule | undefined
      for (const rule of rules) {
        if (!rule.matcher.test(path)) continue
        if (
          !decision ||
          rule.pattern.length > decision.pattern.length ||
          (rule.pattern.length === decision.pattern.length && rule.allow)
        )
          decision = rule
      }
      return decision?.allow ?? true
    },
  }
}

/** A site without robots.txt allows everything and declares no sitemaps. */
export const ALLOW_ALL_ROBOTS: RobotsPolicy = { sitemaps: [], allows: () => true }
