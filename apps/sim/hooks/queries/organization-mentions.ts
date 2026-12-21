import { useEffect } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  MENTION_SUGGESTION_LIMIT,
  type MentionListFamily,
  searchOrganizationMentionsContract,
} from '@/lib/api/contracts/organization-mentions'
import { keepPreviousDataWithin } from '@/hooks/queries/utils/placeholder'

/** Short: a resource created elsewhere should reach the picker on its next opening. */
const ORGANIZATION_MENTIONS_STALE_TIME = 10 * 1000

interface MentionRequest {
  query: string
  family?: MentionListFamily
  workspaceId?: string
  limit: number
}

const organizationMentionKeys = {
  all: ['organization-mentions'] as const,
  searches: () => [...organizationMentionKeys.all, 'search'] as const,
  /** One organization's mention reads, the bound a read's placeholder may cross. */
  organizationSearches: (organizationId: string) =>
    [...organizationMentionKeys.searches(), organizationId] as const,
  search: (organizationId: string, request: MentionRequest) =>
    [
      ...organizationMentionKeys.organizationSearches(organizationId),
      request.query,
      request.family ?? '',
      request.workspaceId ?? '',
      request.limit,
    ] as const,
}

function mentionQueryOptions(organizationId: string, request: MentionRequest, enabled: boolean) {
  return {
    queryKey: organizationMentionKeys.search(organizationId, request),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      requestJson(searchOrganizationMentionsContract, {
        params: { id: organizationId },
        query: request,
        signal,
      }),
    enabled: enabled && Boolean(organizationId),
  }
}

/** One mention read: an `@` query's matches, the organization's workspaces, or every skill. */
export function useOrganizationMentions(
  organizationId: string,
  request: MentionRequest,
  options: { enabled: boolean }
) {
  return useQuery({
    ...mentionQueryOptions(organizationId, request, options.enabled),
    staleTime: ORGANIZATION_MENTIONS_STALE_TIME,
    placeholderData: keepPreviousDataWithin(
      organizationMentionKeys.organizationSearches(organizationId)
    ),
  })
}

/** One read per workspace in `workspaceIds`: each workspace's own resources, family by family. */
export function useWorkspaceMentions(
  organizationId: string,
  workspaceIds: readonly string[],
  options: { enabled: boolean }
) {
  return useQueries({
    queries: workspaceIds.map((workspaceId) => ({
      ...mentionQueryOptions(
        organizationId,
        { query: '', workspaceId, limit: MENTION_SUGGESTION_LIMIT },
        options.enabled
      ),
      staleTime: ORGANIZATION_MENTIONS_STALE_TIME,
    })),
  })
}

/**
 * Marks every mention read stale after any mutation in this tab succeeds, so a resource just
 * created, renamed or deleted is listed as it now is the next time a picker reads.
 */
export function useMentionsFollowMutations() {
  const queryClient = useQueryClient()
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'success')
          void queryClient.invalidateQueries({ queryKey: organizationMentionKeys.all })
      }),
    [queryClient]
  )
}
