import { useMutation, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type RecordSearchHistoryBody,
  recordSearchHistoryContract,
} from '@/lib/api/contracts/knowledge/search-history'
import { searchHistoryKeys } from '@/hooks/queries/utils/search-history-keys'

export function useRecordSearchHistory(organizationId: string, userId: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: RecordSearchHistoryBody) =>
      requestJson(recordSearchHistoryContract, { params: { id: organizationId }, body }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: searchHistoryKeys.list(organizationId, userId) }),
  })
}
