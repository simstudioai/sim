'use client'

import { useEffect, useRef, useState } from 'react'
import { toError } from '@sim/utils/errors'
import frameStyles from '@/components/file-viewer/document-frame.module.css'
import styles from '@/components/file-viewer/pptx-preview.module.css'
import { PreviewControls } from '@/components/file-viewer/preview-controls'
import { PreviewError, resolvePreviewError } from '@/components/file-viewer/preview-shared'
import {
  scaleAroundPoint,
  useDocumentPages,
  useDocumentZoom,
} from '@/components/file-viewer/preview-zoom'
import { useDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'
import { openSimPptxViewer, type SimPptxViewerHandle } from '@/lib/pptx-renderer/sim-pptx-viewer'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

const SLIDE_SELECTOR = '[data-slide-index]'

interface PptxPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
}

/**
 * A presentation drawn by the sandboxed slide renderer, with slide steps and zoom. A new version
 * renders off screen and replaces the one shown only once it is ready.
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
  const [renderError, setRenderError] = useState<string | null>(null)

  const zoom = useDocumentZoom(frame, (percent, anchorX, anchorY) => {
    const viewer = handleRef.current?.viewer
    if (!frame || !viewer) return
    const y = frame.getBoundingClientRect().top + anchorY
    /** The gaps between slides keep their size, so the point is held on the slide under it. */
    let slide: HTMLElement | null = null
    for (const item of frame.querySelectorAll<HTMLElement>(SLIDE_SELECTOR)) {
      if (slide && item.getBoundingClientRect().top > y) break
      slide = item.querySelector<HTMLElement>(':scope > div')
    }
    if (slide) scaleAroundPoint(frame, slide, anchorX, anchorY, () => viewer.setZoom(percent))
  })
  const slides = useDocumentPages(frame, slideCount, SLIDE_SELECTOR)

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !frame || !fileData) return
    const controller = new AbortController()
    const sequence = ++sequenceRef.current
    const next = document.createElement('div')
    next.style.width = '100%'
    next.style.visibility = 'hidden'
    stage.appendChild(next)
    setRenderError(null)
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
        setSlideCount(handle.viewer.slideCount)
        handle.viewer.setZoom(zoom.percentRef.current)
        next.style.visibility = 'visible'
        previousHandle?.destroy()
        previousContainer?.remove()
      } catch (error) {
        next.remove()
        if (!controller.signal.aborted)
          setRenderError(toError(error).message || 'Failed to render presentation')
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

  const failure = resolvePreviewError(preview.error, renderError)
  if (failure) return <PreviewError label='presentation' error={failure} />

  return (
    <>
      {slideCount > 0 && (
        <PreviewControls
          pages={{ ...slides, noun: 'slide' }}
          zoom={{ percent: zoom.percent, onChange: zoom.onChange }}
        />
      )}
      <div ref={setFrame} className={frameStyles.frame}>
        <div ref={stageRef} className={styles.stage} />
      </div>
    </>
  )
}
