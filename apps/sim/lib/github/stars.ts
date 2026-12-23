import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { LRUCache } from 'lru-cache'
import { env } from '@/lib/core/config/env'

const logger = createLogger('GitHubStars')

/**
 * Floor shown only when the live GitHub count can't be fetched. Kept a touch
 * below the real count (~28.9k as of 2026-06) so it never overstates, and
 * bumped periodically.
 */
const FALLBACK_STAR_COUNT = 28900

/**
 * Formats a raw star count for display (e.g. 28900 → "28.9k").
 */
function formatStarCount(num: number): string {
  if (num < 1000) return String(num)
  const formatted = (Math.round(num / 100) / 10).toFixed(1)
  return formatted.endsWith('.0') ? `${formatted.slice(0, -2)}k` : `${formatted}k`
}

const STARS_TTL_MS = 60 * 60 * 1000
/** A slow GitHub must not hold up the page that streams the count in. */
const STARS_TIMEOUT_MS = 5000

/**
 * One hour per process, independent of Next.js fetch caching: a `force-dynamic` page (the deployed
 * chat) makes every `fetch` uncached, which would otherwise ask GitHub on every page view.
 */
const starsCache = new LRUCache<'stars', string>({
  max: 1,
  ttl: STARS_TTL_MS,
  fetchMethod: () => fetchGitHubStars(),
})

/**
 * The Sim repository's GitHub star count, formatted for display. Server-only; cached for an hour,
 * with concurrent misses sharing one request. A failed fetch is not cached: it falls back to a
 * static count and the next call asks GitHub again. Never throws.
 */
export async function getGitHubStars(): Promise<string> {
  try {
    return (await starsCache.fetch('stars')) ?? formatStarCount(FALLBACK_STAR_COUNT)
  } catch (error) {
    logger.warn('Failed to fetch GitHub stars', { error: getErrorMessage(error) })
    return formatStarCount(FALLBACK_STAR_COUNT)
  }
}

async function fetchGitHubStars(): Promise<string> {
  const token = env.GITHUB_TOKEN
  const response = await fetch('https://api.github.com/repos/simstudioai/sim', {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Sim/1.0',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    next: { revalidate: 3600 },
    cache: 'force-cache',
    signal: AbortSignal.timeout(STARS_TIMEOUT_MS),
  })

  if (!response.ok) {
    throw new Error(`GitHub API responded ${response.status}`)
  }

  const data = await response.json()
  const count = Number(data?.stargazers_count)
  if (!Number.isFinite(count)) throw new Error('GitHub API returned no star count')
  return formatStarCount(count)
}
