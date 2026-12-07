import 'server-only'
import type { QueryClient } from '@tanstack/react-query'
import { listSearchHistoryContract } from '@/lib/api/contracts/knowledge/search-history'
import { listSearchHistory } from '@/lib/knowledge/application/search-history'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import {
  asRouteResponse,
  readSessionViewer,
  withinPrefetchBudget,
} from '@/app/(product)/_lib/data/server-read'
import {
  SEARCH_HISTORY_STALE_TIME,
  searchHistoryKeys,
} from '@/hooks/queries/utils/search-history-keys'

/**
 * The viewer's search history, which Home's Searches widget counts, for a viewer Sim Search serves.
 * The history's key names the viewer, so with no session to name one the read gives up its seat.
 */
export async function seedSearchHistory(
  queryClient: QueryClient,
  { organization, searchAccess }: PlatformOrganization
): Promise<void> {
  if (!searchAccess.memberScoped) return
  const viewer = await readSessionViewer()
  if (!viewer) return
  const { principal } = viewer
  await queryClient.prefetchQuery({
    queryKey: searchHistoryKeys.list(organization.id, principal.userId),
    queryFn: () =>
      withinPrefetchBudget(async () =>
        asRouteResponse(
          listSearchHistoryContract,
          await listSearchHistory.execute({ principal, input: { organizationId: organization.id } })
        )
      ),
    staleTime: SEARCH_HISTORY_STALE_TIME,
  })
}
