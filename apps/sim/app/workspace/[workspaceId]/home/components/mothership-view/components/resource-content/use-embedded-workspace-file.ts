import { isBlockingQueryError } from '@/lib/api/client/errors'
import { useWorkspaceFileAtPath, useWorkspaceFileRecord } from '@/hooks/queries/workspace-files'

/**
 * The file an embedded resource tab shows: its record by id — including an addressed chat upload —
 * or, when that id no longer names a live file, the file now at the tab's canonical path. A refused
 * read drops the record; `error` is the failed read, never a missing file.
 */
export function useEmbeddedWorkspaceFile(workspaceId: string, fileId: string, filePath?: string) {
  const record = useWorkspaceFileRecord(workspaceId, fileId)
  const atPath = useWorkspaceFileAtPath(workspaceId, filePath, { enabled: record.data === null })
  const recordFile = isBlockingQueryError(record) ? undefined : record.data
  return {
    file: recordFile ?? atPath.file,
    isResolving: record.isFetching || atPath.isFetching,
    error: record.error ?? atPath.error,
    retry: () => void (record.error ? record.refetch() : atPath.refetch()),
  }
}
