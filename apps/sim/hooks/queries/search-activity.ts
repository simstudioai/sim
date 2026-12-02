import { useMutation } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type RecordSearchOpenBody,
  recordSearchOpenContract,
} from '@/lib/api/contracts/knowledge/search-activity'

/** Counts an opened Search result toward its integration; nothing reads it back on this page. */
export function useRecordSearchOpen(organizationId: string | undefined) {
  return useMutation({
    mutationFn: (body: RecordSearchOpenBody) =>
      requestJson(recordSearchOpenContract, { params: { id: organizationId! }, body }),
  })
}
