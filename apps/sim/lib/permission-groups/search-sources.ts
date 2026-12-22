import {
  LIVE_SEARCH_PROVIDER_IDS,
  type LiveSearchProviderId,
} from '@/lib/knowledge/search/live-provider-catalog'
import { allowlistDenies } from '@/lib/permission-groups/capabilities'

/**
 * `allowedSearchSources` with one source opened to everyone or left to people with a grant.
 * Withholding the first source lists every other one, so nothing else changes; once every source
 * is allowed again the list is dropped.
 */
export function withSearchSourceAllowed(
  allowed: LiveSearchProviderId[] | null,
  source: LiveSearchProviderId,
  everyone: boolean
): LiveSearchProviderId[] | null {
  const listed = LIVE_SEARCH_PROVIDER_IDS.filter((id) =>
    id === source ? everyone : !allowlistDenies(allowed, id)
  )
  return listed.length === LIVE_SEARCH_PROVIDER_IDS.length ? null : listed
}
