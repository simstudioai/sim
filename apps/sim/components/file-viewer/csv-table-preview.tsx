'use client'

import { useMemo } from 'react'
import { CsvGridPreview } from '@/components/file-viewer/csv-grid-preview'
import { PreviewError, resolvePreviewError } from '@/components/file-viewer/preview-shared'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { useWorkspaceCsvPreview } from '@/hooks/queries/workspace-file-table'

interface CsvTablePreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
  /** A viewer who cannot create tables is not offered the import. */
  readOnly: boolean
}

/**
 * A CSV too large for the editor: the server streams its first records, drawn on the spreadsheet
 * grid, and when there are more a notice offers to import the whole file as a table.
 */
export function CsvTablePreview({ file, workspaceId, readOnly }: CsvTablePreviewProps) {
  const version = Number(new Date(file.updatedAt)) || file.size
  const { data, error } = useWorkspaceCsvPreview(workspaceId, file.id, file.key, version)
  const records = useMemo(() => (data ? [data.headers, ...data.rows] : []), [data])
  const failure = resolvePreviewError((error as Error | null) ?? null, null)
  if (failure) return <PreviewError label='CSV' error={failure} />
  if (!data) return null
  return (
    <CsvGridPreview
      records={records}
      truncated={data.truncated}
      workspaceId={workspaceId}
      file={file}
      readOnly={readOnly}
    />
  )
}
