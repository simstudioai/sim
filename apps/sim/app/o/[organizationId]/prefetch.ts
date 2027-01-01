import type { SessionPrincipal } from '@sim/auth/principal'
import type { QueryClient } from '@tanstack/react-query'
import type { ContractJsonResponse } from '@/lib/api/contracts'
import type { listSearchHistoryContract } from '@/lib/api/contracts/knowledge/search-history'
import { listOrganizationChats } from '@/lib/mothership/chat/organization-chats'
import { prefetchUserProfile } from '@/lib/users/prefetch-user-profile'
import { seedWorkspaceList } from '@/lib/workspaces/seed-workspace-list'
import {
  mapChat,
  MOTHERSHIP_CHAT_LIST_STALE_TIME,
  mothershipChatKeys,
} from '@/hooks/queries/mothership-chats'
import {
  SEARCH_HISTORY_STALE_TIME,
  searchHistoryKeys,
} from '@/hooks/queries/utils/search-history-keys'

/**
 * Settles the org sidebar's reads before hydration, using the client keys and
 * mappers. Chat access goes through the same authorized operation as the API;
 * failed reads stay out of hydration so the client can retry them.
 */
export async function prefetchOrganizationSidebar(
  queryClient: QueryClient,
  organizationId: string,
  principal: SessionPrincipal,
  activeOrganizationId: string | null
): Promise<void> {
  await Promise.all([
    prefetchOrganizationChats(queryClient, organizationId, principal),
    seedWorkspaceList(queryClient, principal.userId, activeOrganizationId),
    prefetchUserProfile(queryClient, principal.userId),
  ])
}

/**
 * Settles the org's active chat list (the sidebar's history and Home's chat Recents) before
 * hydration, through the same authorized operation as the API; a failed read stays out.
 */
export async function prefetchOrganizationChats(
  queryClient: QueryClient,
  organizationId: string,
  principal: SessionPrincipal
): Promise<void> {
  await queryClient.prefetchQuery({
    queryKey: mothershipChatKeys.organizationList(organizationId, 'active'),
    queryFn: async () => {
      const chats = await listOrganizationChats.execute({
        principal,
        input: { organizationId, scope: 'active' },
      })
      return chats.map(mapChat)
    },
    staleTime: MOTHERSHIP_CHAT_LIST_STALE_TIME,
  })
}

/**
 * Settles org Home's document Recents before hydration, so the row shows with the chats the
 * sidebar prefetch already settled. Shaped as the API presents it; a failed read stays out.
 */
export async function prefetchSearchHistory(
  queryClient: QueryClient,
  organizationId: string,
  principal: SessionPrincipal
): Promise<void> {
  await queryClient.prefetchQuery({
    queryKey: searchHistoryKeys.list(organizationId, principal.userId),
    queryFn: async () => {
      // Loaded only here, where the caller has checked Search is on for this person.
      const { listSearchHistory } = await import('@/ee/sim-search/application/search-history')
      return {
        ...(await listSearchHistory.execute({ principal, input: { organizationId } })),
        queries: [],
      } satisfies ContractJsonResponse<typeof listSearchHistoryContract>
    },
    staleTime: SEARCH_HISTORY_STALE_TIME,
  })
}
