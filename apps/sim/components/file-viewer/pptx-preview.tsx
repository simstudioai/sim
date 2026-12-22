'use client'

import { useEffect, useRef, useState } from 'react'
import { toError } from '@sim/utils/errors'
import frameStyles from '@/components/file-viewer/document-frame.module.css'
import { PreviewControls } from '@/components/file-viewer/preview-controls'
import { PreviewError, resolvePreviewError } from '@/components/file-viewer/preview-shared'
import { useDocumentPages, useDocumentZoom } from '@/components/file-viewer/preview-zoom'
import { useDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'
import { useFadingEdges } from '@/components/file-viewer/use-fading-edges'
import { openSimPptxViewer, type SimPptxViewerHandle } from '@/lib/pptx-renderer/sim-pptx-viewer'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

interface PptxPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
}

/**
 * A presentation drawn by the sandboxed slide renderer, each slide as wide as the page's column, with
 * slide steps and zoom. A new version renders off screen and replaces the one shown once it is ready.
 */
export function PptxPreview({ file, workspaceId }: PptxPreviewProps) {
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data
  const stageRef = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const handleRef = useRef<SimPptxViewerHandle | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const sequenceRef = useRef(0)
  const [slideCount, setSlideCount] = useState(0)
  /** Why a version could not be drawn, kept with it so the next one is tried afresh. */
  const [failed, setFailed] = useState<{ data: ArrayBuffer; message: string } | null>(null)

  useFadingEdges(frame)
  const zoom = useDocumentZoom(frame, (width) => handleRef.current?.viewer.setWidth(width))
  const slides = useDocumentPages(frame, slideCount)

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !frame || !fileData) return
    const controller = new AbortController()
    const sequence = ++sequenceRef.current
    const next = document.createElement('div')
    next.className = frameStyles.pages
    next.style.visibility = 'hidden'
    stage.appendChild(next)
    const render = async () => {
      try {
        const handle = await openSimPptxViewer({
          buffer: fileData,
          container: next,
          scrollContainer: frame,
          signal: controller.signal,
          onSlideError: () => {},
        })
        if (controller.signal.aborted || sequence !== sequenceRef.current) {
          handle.destroy()
          next.remove()
          return
        }
        const previousHandle = handleRef.current
        const previousContainer = containerRef.current
        handleRef.current = handle
        containerRef.current = next
        for (const slide of next.querySelectorAll<HTMLElement>('[data-slide-index] > div')) {
          slide.classList.add(frameStyles.page)
          slide.dataset.page = ''
        }
        setSlideCount(handle.viewer.slideCount)
        handle.viewer.setWidth(zoom.widthRef.current)
        next.style.visibility = 'visible'
        previousHandle?.destroy()
        previousContainer?.remove()
      } catch (error) {
        next.remove()
        if (!controller.signal.aborted)
          setFailed({
            data: fileData,
            message: toError(error).message || 'Failed to render presentation',
          })
      }
    }
    void render()
    return () => {
      controller.abort()
      if (containerRef.current !== next) next.remove()
    }
  }, [frame, fileData])

  useEffect(
    () => () => {
      sequenceRef.current += 1
      handleRef.current?.destroy()
      containerRef.current?.remove()
    },
    []
  )

  const failure = resolvePreviewError(
    preview.error,
    failed && failed.data === fileData ? failed.message : null
  )
  if (failure) return <PreviewError label='presentation' error={failure} />

  return (
    <>
      {slideCount > 0 && (
        <PreviewControls
          pages={{ ...slides, noun: 'slide' }}
          zoom={{ percent: zoom.percent, onChange: zoom.onChange, onFit: zoom.onFit }}
        />
      )}
      <div ref={setFrame} className={frameStyles.frame}>
        <div ref={stageRef} className={frameStyles.pages} />
      </div>
    </>
  )
}
