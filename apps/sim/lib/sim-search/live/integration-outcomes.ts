import type { SearchIntegrationOutcome } from '@/lib/organizations/member-activity/record'
import type { LiveSearchProviderId } from '@/lib/sim-search/live/provider-catalog'

/** Failures, most severe first: a search that met several kinds reports the first it met. */
const FAILURE_SEVERITY: readonly SearchIntegrationOutcome[] = [
  'unavailable',
  'timeout',
  'rate_limited',
  'reconnect',
]

/**
 * How each integration served one search, from the status of every account and native query that
 * searched it. One status throughout is that status. Any answer among them (`ok` or `partial`)
 * mixed with anything else is `partial`: the integration served the search, but not all of it.
 * Only failures of different kinds report the most severe of them.
 */
export function integrationOutcomes(
  searched: readonly { provider: LiveSearchProviderId; status: SearchIntegrationOutcome }[]
): Map<LiveSearchProviderId, SearchIntegrationOutcome> {
  const statuses = new Map<LiveSearchProviderId, Set<SearchIntegrationOutcome>>()
  for (const { provider, status } of searched) {
    const seen = statuses.get(provider)
    if (seen) seen.add(status)
    else statuses.set(provider, new Set([status]))
  }
  const outcomes = new Map<LiveSearchProviderId, SearchIntegrationOutcome>()
  for (const [provider, seen] of statuses) {
    const [only] = seen
    if (seen.size === 1) outcomes.set(provider, only)
    else if (seen.has('ok') || seen.has('partial')) outcomes.set(provider, 'partial')
    else outcomes.set(provider, FAILURE_SEVERITY.find((failure) => seen.has(failure)) ?? only)
  }
  return outcomes
}
