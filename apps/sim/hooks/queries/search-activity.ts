import { useMutation } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type RecordSearchOpenBody,
  recordSearchOpenContract,
} from '@/lib/api/contracts/knowledge/search-activity'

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
      requestJson(recordSearchOpenContract, {
        params: { id: organizationId },
        body,
        keepalive: true,
      }),
  })
}
