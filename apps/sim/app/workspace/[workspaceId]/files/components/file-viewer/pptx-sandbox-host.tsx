'use client'

import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { bindPreviewWheelZoom } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import type { SimPptxViewerHandle } from '@/lib/pptx-renderer/sim-pptx-viewer'
import { PreviewToolbar } from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-toolbar'
import {
  PREVIEW_ZOOM_MAX,
  PREVIEW_ZOOM_MIN,
  zoomPreviewByWheel,
  zoomPreviewIn,
  zoomPreviewOut,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-zoom'

const logger = createLogger('PptxSandboxHost')

let rendererLoad: Promise<typeof import('@/lib/pptx-renderer/sim-pptx-viewer')> | null = null

/**
 * Loads the deck renderer once, on first use, so it is not part of every file view. A deck's
 * preview starts it while the file downloads; a failed load is retried on the next call.
 */
export function loadPptxRenderer() {
  rendererLoad ??= import('@/lib/pptx-renderer/sim-pptx-viewer').catch((error: unknown) => {
    rendererLoad = null
    throw error
  })
  return rendererLoad
}

/** The viewer takes its zoom in percent. */
const ZOOM_MIN = PREVIEW_ZOOM_MIN * 100
const ZOOM_MAX = PREVIEW_ZOOM_MAX * 100

interface PptxSandboxHostProps {
  buffer: ArrayBuffer
  onRenderStart?: () => void
  onRenderComplete?: () => void
  onRenderError?: (error: Error) => void
}

export const PptxSandboxHost = memo(function PptxSandboxHost({
  buffer,
  onRenderStart,
  onRenderComplete,
  onRenderError,
}: PptxSandboxHostProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const activeHandleRef = useRef<SimPptxViewerHandle | null>(null)
  const activeContainerRef = useRef<HTMLDivElement | null>(null)
  const renderSequenceRef = useRef(0)
  const onRenderStartRef = useRef(onRenderStart)
  const onRenderCompleteRef = useRef(onRenderComplete)
  const onRenderErrorRef = useRef(onRenderError)
  const zoomPercentRef = useRef(100)
  /**
   * Where the newest zoom leaves the scroll once its render is done, so the next one builds on it. A
   * failed render leaves the deck empty and the scroll at the top, so this still holds the place.
   */
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null)

  onRenderStartRef.current = onRenderStart
  onRenderCompleteRef.current = onRenderComplete
  onRenderErrorRef.current = onRenderError
  const [zoomPercent, setZoomPercent] = useState(100)
  const [slideCount, setSlideCount] = useState(0)
  const [currentSlide, setCurrentSlide] = useState(1)

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    const controller = new AbortController()
    const sequence = ++renderSequenceRef.current
    const nextContainer = document.createElement('div')
    nextContainer.style.width = '100%'
    nextContainer.style.visibility = 'hidden'
    stage.appendChild(nextContainer)

    onRenderStartRef.current?.()

    async function render() {
      try {
        const { openSimPptxViewer } = await loadPptxRenderer()
        const handle = await openSimPptxViewer({
          buffer,
          container: nextContainer,
          scrollContainer: scrollContainerRef.current ?? undefined,
          signal: controller.signal,
          onSlideChange: (index) => setCurrentSlide(index + 1),
          onSlideError: (slideIndex, error) => {
            logger.warn('PPTX slide render failed', {
              slideIndex,
              error: toError(error).message,
            })
          },
        })

        if (controller.signal.aborted || sequence !== renderSequenceRef.current) {
          handle.destroy()
          nextContainer.remove()
          return
        }

        const previousHandle = activeHandleRef.current
        const previousContainer = activeContainerRef.current
        activeHandleRef.current = handle
        activeContainerRef.current = nextContainer
        pendingScrollRef.current = null
        setSlideCount(handle.viewer.slideCount)
        setCurrentSlide(handle.viewer.currentSlideIndex + 1)
        if (zoomPercentRef.current !== 100) {
          await handle.viewer.setZoom(zoomPercentRef.current)
        }
        nextContainer.style.visibility = 'visible'
        previousHandle?.destroy()
        previousContainer?.remove()
        onRenderCompleteRef.current?.()
      } catch (error) {
        nextContainer.remove()
        // Aborted means a newer render superseded this one — don't report.
        if (controller.signal.aborted) return

        logger.error('PPTX render failed', { error: toError(error).message })
        onRenderErrorRef.current?.(toError(error))
      }
    }

    render()

    return () => {
      controller.abort()
      if (activeContainerRef.current !== nextContainer) {
        nextContainer.remove()
      }
    }
  }, [buffer])

  useEffect(() => {
    return () => {
      renderSequenceRef.current += 1
      activeHandleRef.current?.destroy()
      activeContainerRef.current?.remove()
    }
  }, [])

  const applyZoomAt = useCallback(async (nextZoom: number, anchorX: number, anchorY: number) => {
    const container = scrollContainerRef.current
    if (!container) return

    const clampedZoom = Math.round(Math.min(Math.max(nextZoom, ZOOM_MIN), ZOOM_MAX))
    if (clampedZoom === zoomPercentRef.current) return
    const ratio = clampedZoom / zoomPercentRef.current
    const style = window.getComputedStyle(container)
    const paddingLeft = Number.parseFloat(style.paddingLeft) || 0
    const paddingTop = Number.parseFloat(style.paddingTop) || 0
    const from = pendingScrollRef.current ?? {
      left: container.scrollLeft,
      top: container.scrollTop,
    }
    const target = {
      left: Math.max(0, (from.left + anchorX - paddingLeft) * ratio + paddingLeft - anchorX),
      top: Math.max(0, (from.top + anchorY - paddingTop) * ratio + paddingTop - anchorY),
    }

    pendingScrollRef.current = target
    zoomPercentRef.current = clampedZoom
    setZoomPercent(clampedZoom)
    try {
      await activeHandleRef.current?.viewer.setZoom(clampedZoom)
      container.scrollLeft = target.left
      container.scrollTop = target.top
      if (pendingScrollRef.current === target) pendingScrollRef.current = null
    } catch (error) {
      logger.warn('PPTX zoom render failed', { error: toError(error).message })
    }
  }, [])

  const applyZoomFromCenter = useCallback(
    (nextZoom: number): Promise<void> => {
      const container = scrollContainerRef.current
      return applyZoomAt(
        nextZoom,
        container ? container.clientWidth / 2 : 0,
        container ? container.clientHeight / 2 : 0
      )
    },
    [applyZoomAt]
  )

  useEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return

    return bindPreviewWheelZoom(container, (event) => {
      const rect = container.getBoundingClientRect()
      void applyZoomAt(
        zoomPreviewByWheel(zoomPercentRef.current / 100, event) * 100,
        event.clientX - rect.left,
        event.clientY - rect.top
      )
    })
  }, [applyZoomAt])

  async function goToSlide(slideNumber: number) {
    if (!activeHandleRef.current || slideCount <= 0) return
    const clampedSlide = Math.min(Math.max(slideNumber, 1), slideCount)
    setCurrentSlide(clampedSlide)
    await activeHandleRef.current.viewer.goToSlide(clampedSlide - 1)
  }

  return (
    <div className='flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[var(--surface-1)]'>
      <PreviewToolbar
        navigation={{
          current: currentSlide,
          total: slideCount,
          label: 'slide',
          canPrevious: slideCount > 0 && currentSlide > 1,
          canNext: slideCount > 0 && currentSlide < slideCount,
          onPrevious: () => goToSlide(currentSlide - 1),
          onNext: () => goToSlide(currentSlide + 1),
        }}
        zoom={{
          label: `${zoomPercent}%`,
          canZoomOut: zoomPercent > ZOOM_MIN,
          canZoomIn: zoomPercent < ZOOM_MAX,
          onReset: () => {
            void applyZoomFromCenter(100)
          },
          onZoomOut: () => {
            void applyZoomFromCenter(zoomPreviewOut(zoomPercent / 100) * 100)
          },
          onZoomIn: () => {
            void applyZoomFromCenter(zoomPreviewIn(zoomPercent / 100) * 100)
          },
        }}
      />
      <div
        ref={scrollContainerRef}
        className='relative flex min-h-0 flex-1 scroll-pt-6 items-start overflow-auto bg-[var(--surface-1)] p-6'
      >
        <div ref={stageRef} className='mx-auto w-full max-w-[960px]' />
      </div>
    </div>
  )
})
