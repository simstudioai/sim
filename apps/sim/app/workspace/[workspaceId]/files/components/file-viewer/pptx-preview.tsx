'use client'

import { memo, useEffect, useState } from 'react'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import {
  loadPptxRenderer,
  PptxSandboxHost,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/pptx-sandbox-host'
import {
  PREVIEW_LOADING_OVERLAY,
  PreviewError,
  PreviewLoadingFrame,
  resolvePreviewError,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import { useDocPreviewBinary } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-doc-preview-binary'

export const PptxPreview = memo(function PptxPreview({
  file,
  workspaceId,
}: {
  file: WorkspaceFileRecord
  workspaceId: string
}) {
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data

  const [hasRendered, setHasRendered] = useState(false)
  const [renderError, setRenderError] = useState<Error | null>(null)

  useEffect(() => {
    // Fetched alongside the deck; a failed load is reported by the render that awaits it.
    loadPptxRenderer().catch(() => {})
  }, [])

  useEffect(() => {
    setRenderError(null)
    setHasRendered(false)
  }, [fileData])

  function handleRenderStart() {
    setRenderError(null)
  }

  function handleRenderComplete() {
    setHasRendered(true)
  }

  const error = resolvePreviewError(preview.error, renderError)

  if (error) return <PreviewError label='presentation' error={error} />

  if (!fileData) {
    return <PreviewLoadingFrame className='h-full flex-1' tone='surface' />
  }

  return (
    <div className='relative flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--surface-1)]'>
      <PptxSandboxHost
        buffer={fileData}
        onRenderStart={handleRenderStart}
        onRenderComplete={handleRenderComplete}
        onRenderError={setRenderError}
      />
      {!hasRendered && PREVIEW_LOADING_OVERLAY}
    </div>
  )
})
