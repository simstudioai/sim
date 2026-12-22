'use client'

import dynamic from 'next/dynamic'
import {
  PreviewError,
  PreviewErrorBoundary,
  resolvePreviewError,
} from '@/components/file-viewer/preview-shared'
import { useDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

const PdfViewer = dynamic(
  () => import('@/components/file-viewer/pdf-viewer').then((module) => module.PdfViewer),
  { ssr: false }
)

interface PdfPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
  /** Whether this document claims Cmd/Ctrl+F. */
  enableFind: boolean
}

/** A PDF, uploaded or generated: its bytes are read once ready and drawn page by page. */
export function PdfPreview({ file, workspaceId, enableFind }: PdfPreviewProps) {
  const preview = useDocPreviewBinary(workspaceId, file)
  const error = resolvePreviewError(preview.error, null)
  if (error) return <PreviewError label='PDF' error={error} />
  if (!preview.data) return null
  return (
    <PreviewErrorBoundary key={`${file.id}:${preview.revision}`} label='PDF'>
      <PdfViewer buffer={preview.data} filename={file.name} enableFind={enableFind} />
    </PreviewErrorBoundary>
  )
}
