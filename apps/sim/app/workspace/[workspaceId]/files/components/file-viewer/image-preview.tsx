'use client'

import { memo, useState } from 'react'
import { cn } from '@sim/emcn'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { resolveEffectiveMimeType } from '@/lib/uploads/utils/file'
import { useStoredBytesProbe } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-stored-bytes-probe'
import { useFileContentSource } from '@/hooks/use-file-content-source'
import {
  FILE_LOAD_FAILED,
  PREVIEW_LOADING_OVERLAY,
  PreviewError,
  TRANSPARENCY_GRID,
  UnsupportedPreview,
} from './preview-shared'
import { ZoomablePreview } from './zoomable-preview'

const HEIC_MIME_TYPE_RE = /^image\/hei[cf]\b/i

interface ImagePreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
}

export const ImagePreview = memo(function ImagePreview({ file, workspaceId }: ImagePreviewProps) {
  const source = useFileContentSource()
  const probeStoredBytes = useStoredBytesProbe({ workspaceId, fileId: file.id })

  /**
   * Whether to ask for a JPEG rendition of a HEIC. The server has to read the whole file to build
   * one, so every other image streams, unless its bytes turn out to be a HEIC under another name.
   */
  const [asRendition, setAsRendition] = useState(() =>
    HEIC_MIME_TYPE_RE.test(resolveEffectiveMimeType(file.type, file.name))
  )
  /** A content write mints a new storage key, so the parent's `key={file.key}` resets this. */
  const [status, setStatus] = useState<'loading' | 'loaded' | 'undecodable' | 'unavailable'>(
    'loading'
  )

  const src = source.buildUrl(file.key, {
    /** Busts the browser cache across content writes. */
    version: Number(new Date(file.updatedAt)) || file.size,
    preview: asRendition,
  })

  async function handleError() {
    if (!(await probeStoredBytes(src))) setStatus('unavailable')
    else if (asRendition) setStatus('undecodable')
    else setAsRendition(true)
  }

  if (status === 'undecodable') {
    return (
      <UnsupportedPreview
        name={file.name}
        reason="This image is damaged or in a format that can't be shown here. Download it to view it."
      />
    )
  }
  if (status === 'unavailable') return <PreviewError label='image' error={FILE_LOAD_FAILED} />

  return (
    <div className='relative flex min-h-0 flex-1 flex-col'>
      <ZoomablePreview className='flex flex-1' contentClassName='size-full'>
        <img
          src={src}
          alt={file.name}
          className={cn(
            'max-h-full max-w-full select-none rounded-md object-contain',
            status === 'loaded' && TRANSPARENCY_GRID
          )}
          draggable={false}
          loading='eager'
          onLoad={() => setStatus('loaded')}
          onError={handleError}
        />
      </ZoomablePreview>
      {status === 'loading' && PREVIEW_LOADING_OVERLAY}
    </div>
  )
})
