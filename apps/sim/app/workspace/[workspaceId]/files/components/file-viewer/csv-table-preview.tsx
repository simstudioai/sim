'use client'

import { memo, useMemo } from 'react'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { CsvGridPreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/csv-grid-preview'
import {
  PreviewError,
  PreviewLoadingFrame,
  resolvePreviewError,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import { useWorkspaceCsvPreview } from '@/hooks/queries/workspace-file-table'

/**
 * Read-only preview for a CSV that is too large to load fully into the editor. Streams only the
 * first {@link CSV_PREVIEW_MAX_ROWS} rows from storage; when there are more, a warning toast offers
 * "Import as a table", which builds a full Table from the file (memory-safe streaming import).
 */
export const CsvTablePreview = memo(function CsvTablePreview({
  file,
  workspaceId,
}: {
  file: WorkspaceFileRecord
  workspaceId: string
}) {
  const version = Number(new Date(file.updatedAt)) || file.size
  const {
    data,
    isLoading,
    error: fetchError,
  } = useWorkspaceCsvPreview(workspaceId, file.id, file.key, version)
  const records = useMemo(() => (data ? [data.headers, ...data.rows] : []), [data])

  const error = resolvePreviewError((fetchError as Error | null) ?? null, null)
  if (error) return <PreviewError label='CSV' error={error} />
  if (isLoading || !data) {
    return <PreviewLoadingFrame className='flex flex-1 flex-col overflow-hidden' />
  }

  return (
    <CsvGridPreview
      records={records}
      truncated={data.truncated}
      workspaceId={workspaceId}
      file={file}
    />
  )
})
