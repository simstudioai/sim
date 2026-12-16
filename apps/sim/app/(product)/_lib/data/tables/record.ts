'use client'

import { isApiClientError } from '@/lib/api/client/errors'
import { queryRead } from '@/app/(product)/_lib/shared/workspace-records'
import { useTable } from '@/hooks/queries/tables'

/** A table's read for its page. A table that no longer exists reads as missing rather than failed. */
export function useTableRecord(workspaceId: string, tableId: string) {
  const query = useTable(workspaceId, tableId)
  return {
    missing: isApiClientError(query.error) && query.error.status === 404,
    read: queryRead(query, 'This table could not be loaded.'),
  }
}
