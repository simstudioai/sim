import { useMutation, useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  getSearchActivityContract,
  type RecordSearchOpenBody,
  recordSearchOpenContract,
  type SearchActivityQuery,
} from '@/lib/api/contracts/knowledge/search-activity'

const SEARCH_ACTIVITY_STALE_TIME = 60 * 1000

/** Keyed by the viewer too: the counts are theirs alone, so another account never reads them. */
const searchActivityKeys = {
  all: ['search-activity'] as const,
  ranges: () => [...searchActivityKeys.all, 'range'] as const,
  range: (organizationId: string, userId: string | undefined, range: SearchActivityQuery) =>
    [
      ...searchActivityKeys.ranges(),
      organizationId,
      userId ?? '',
      range.startDate,
      range.endDate,
      range.timezone ?? '',
    ] as const,
}

/** The viewer's own Sim Search searches per calendar day of the range. */
export function useSearchActivity(
  organizationId: string,
  userId: string | undefined,
  range: SearchActivityQuery,
  { enabled = true }: { enabled?: boolean } = {}
) {
  return useQuery({
    queryKey: searchActivityKeys.range(organizationId, userId, range),
    queryFn: ({ signal }) =>
      requestJson(getSearchActivityContract, {
        params: { id: organizationId },
        query: range,
        signal,
      }),
    enabled: Boolean(organizationId && userId) && enabled,
    staleTime: SEARCH_ACTIVITY_STALE_TIME,
  })
}

interface RecordSearchOpenVariables extends RecordSearchOpenBody {
  organizationId: string
}

/**
 * Counts an opened Search result toward its integration. No client query reads these counts, so
 * there is nothing to invalidate.
 */
export function useRecordSearchOpen() {
  return useMutation({
    mutationFn: ({ organizationId, ...body }: RecordSearchOpenVariables) =>
      requestJson(recordSearchOpenContract, { params: { id: organizationId }, body }),
  })
}
