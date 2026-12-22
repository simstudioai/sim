'use client'

import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { PreviewControls } from '@/components/file-viewer/preview-controls'
import { bindWheelZoom } from '@/components/file-viewer/preview-wheel'
import { wheelZoomPercent, ZOOM_MAX } from '@/components/file-viewer/preview-zoom'
import styles from '@/components/file-viewer/zoomable-preview.module.css'

interface Offset {
  x: number
  y: number
}

interface Size {
  width: number
  height: number
}

function elementSize(element: HTMLElement | null): Size {
  return element
    ? { width: element.offsetWidth, height: element.offsetHeight }
    : { width: 0, height: 0 }
}

function hasArea(size: Size) {
  return size.width > 0 && size.height > 0
}

/** How far a preview shrunk to fit zooms in: to the largest preset of the content's own size. */
function maxPercent(base: number) {
  return Math.round(ZOOM_MAX / base)
}

/** The scale that shows the whole content: its own size, or smaller where the stage is. */
function wholeScale(stage: Size, content: Size): number {
  return Math.min(1, stage.width / content.width, stage.height / content.height)
}

function clampOffset(container: Size, content: Size, offset: Offset, scale: number): Offset {
  if (!hasArea(container) || !hasArea(content)) return offset
  const maxX = Math.max(0, (content.width * scale - container.width) / 2)
  const maxY = Math.max(0, (content.height * scale - container.height) / 2)
  return {
    x: Math.min(Math.max(offset.x, -maxX), maxX),
    y: Math.min(Math.max(offset.y, -maxY), maxY),
  }
}

interface ZoomablePreviewProps {
  children: ReactNode
}

/** Which edges the shared scroll fade covers, as `useScrollEdges` names them for a native scroller. */
function fadedEdges(start: boolean, end: boolean) {
  if (start) return end ? 'both' : 'start'
  return end ? 'end' : 'none'
}

/**
 * A zoomable, pannable stage for an image or a diagram. 100% shows it whole, at its own size or
 * fitted where that overflows. The wheel or a pinch zooms around the pointer, and a scroll or a drag
 * pans.
 */
export function ZoomablePreview({ children }: ZoomablePreviewProps) {
  const [percent, setPercent] = useState(100)
  const [max, setMax] = useState(ZOOM_MAX)
  const viewportRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  /** Unrounded, so a pinch's small steps add up instead of rounding away. */
  const percentRef = useRef(100)
  /** The scale 100% stands for. */
  const baseRef = useRef(1)
  const offsetRef = useRef<Offset>({ x: 0, y: 0 })
  const sizesRef = useRef<{ container: Size; content: Size }>({
    container: { width: 0, height: 0 },
    content: { width: 0, height: 0 },
  })
  const dragRef = useRef<{ pointerId: number; x: number; y: number; from: Offset } | null>(null)

  /** The transform is set on the element itself: it follows every pointer move. */
  const paint = useCallback((nextPercent: number, nextOffset: Offset) => {
    const { container, content } = sizesRef.current
    const scale = (baseRef.current * nextPercent) / 100
    const offset = clampOffset(container, content, nextOffset, scale)
    percentRef.current = nextPercent
    offsetRef.current = offset
    if (contentRef.current)
      contentRef.current.style.transform = `translate(${offset.x}px, ${offset.y}px) scale(${scale})`
    const beyond = (content.height * scale - container.height) / 2
    if (viewportRef.current)
      viewportRef.current.dataset.edges = fadedEdges(beyond - offset.y > 1, beyond + offset.y > 1)
    setPercent(Math.round(nextPercent))
  }, [])

  const zoomTo = useCallback(
    (nextPercent: number, anchorX?: number, anchorY?: number) => {
      const { container } = sizesRef.current
      const ratio = nextPercent / percentRef.current
      const fromCenterX = (anchorX ?? container.width / 2) - container.width / 2
      const fromCenterY = (anchorY ?? container.height / 2) - container.height / 2
      const offset = offsetRef.current
      paint(nextPercent, {
        x: offset.x * ratio + fromCenterX * (1 - ratio),
        y: offset.y * ratio + fromCenterY * (1 - ratio),
      })
    },
    [paint]
  )

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    return bindWheelZoom(
      viewport,
      (event) => {
        const rect = viewport.getBoundingClientRect()
        zoomTo(
          wheelZoomPercent(percentRef.current, event, maxPercent(baseRef.current)),
          event.clientX - rect.left,
          event.clientY - rect.top
        )
      },
      (event) => {
        const offset = offsetRef.current
        paint(percentRef.current, { x: offset.x - event.deltaX, y: offset.y - event.deltaY })
      }
    )
  }, [zoomTo, paint])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const content = contentRef.current
    if (!viewport || !content) return
    const measure = () => {
      const sizes = { container: elementSize(viewport), content: elementSize(content) }
      const stage = elementSize(stageRef.current)
      sizesRef.current = sizes
      if (!hasArea(stage) || !hasArea(sizes.content)) return
      baseRef.current = wholeScale(stage, sizes.content)
      setMax(maxPercent(baseRef.current))
      paint(percentRef.current, offsetRef.current)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(content)
    return () => observer.disconnect()
  }, [paint])

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragRef.current || !event.isPrimary) return
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: offsetRef.current,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.dataset.dragging = ''
    event.preventDefault()
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag?.pointerId !== event.pointerId) return
    paint(percentRef.current, {
      x: drag.from.x + event.clientX - drag.x,
      y: drag.from.y + event.clientY - drag.y,
    })
  }

  const handlePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    delete event.currentTarget.dataset.dragging
  }

  return (
    <>
      <PreviewControls zoom={{ percent, max, onChange: zoomTo }} />
      <div
        ref={viewportRef}
        role='application'
        aria-label='Zoomable preview'
        data-scroll-axis='vertical'
        className={styles.viewport}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
      >
        <div ref={stageRef} className={styles.stage}>
          <div ref={contentRef} className={styles.content}>
            {children}
          </div>
        </div>
      </div>
    </>
  )
}
