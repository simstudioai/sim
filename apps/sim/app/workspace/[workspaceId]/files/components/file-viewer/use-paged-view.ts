'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { bindPreviewWheelZoom } from '@sim/emcn'
import {
  PREVIEW_ZOOM_MAX,
  PREVIEW_ZOOM_MIN,
  zoomPreviewByWheel,
  zoomPreviewIn,
  zoomPreviewOut,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-zoom'

/** Space the caller leaves above and below the scaled content, in CSS px. */
const PAGED_VIEW_PADDING = 24
/** How much of the space above a page stays in view when the reader jumps to it. */
const PAGE_JUMP_MARGIN = 16

interface UsePagedViewProps {
  pageCount: number
  /** Width to lay the content out at. A zoom of 100% then fits it to the viewport. */
  contentWidth: number
  /** Changes when other pages replace these, so the counter is read from the new ones. */
  pagesVersion?: unknown
}

/**
 * Zoom, page jumps and the page counter for a document laid out as one column of pages.
 *
 * The caller renders a scroll container (`scrollRef`) holding a positioned content element
 * (`contentRef`) inside a wrapper padded {@link PAGED_VIEW_PADDING} above and below and by the
 * page gutter at the sides (read from the wrapper), and marks each page with `data-page`.
 * The content is sized once and scaled as a whole with CSS `zoom`, so neither zooming nor resizing
 * the panel lays a page out again. Page positions are read in the content's own unscaled
 * coordinates, which browsers agree on, unlike client rects under `zoom`.
 */
export function usePagedView({ pageCount, contentWidth, pagesVersion }: UsePagedViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef(1)
  const fitScaleRef = useRef(0)
  const scaleRef = useRef(1)
  /** The page last jumped to, and where that left the scroll. */
  const jumpRef = useRef<{ page: number; scrollTop: number } | null>(null)

  const [zoom, setZoom] = useState(1)
  const [fitScale, setFitScale] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)

  /** The wrapper's side padding: the page gutter, so a page starts on the page's text edge. */
  function inlinePadding() {
    const wrapper = contentRef.current?.parentElement
    return wrapper ? Number.parseFloat(getComputedStyle(wrapper).paddingLeft) || 0 : 0
  }

  function pageElements() {
    return Array.from(contentRef.current?.querySelectorAll<HTMLElement>('[data-page]') ?? [])
  }

  /**
   * Counts the page filling most of the viewport. A page jumped to stays current until the reader
   * scrolls, since a short page, or one near the end, can be unable to fill it.
   */
  function trackCurrentPage() {
    const scroll = scrollRef.current
    if (!scroll || scroll.scrollTop === jumpRef.current?.scrollTop) return
    jumpRef.current = null
    const top = (scroll.scrollTop - PAGED_VIEW_PADDING) / scaleRef.current
    const bottom = top + scroll.clientHeight / scaleRef.current
    let mostVisible = 0
    let current = 1
    pageElements().forEach((page, index) => {
      const pageBottom = page.offsetTop + page.offsetHeight
      const visible = Math.min(bottom, pageBottom) - Math.max(top, page.offsetTop)
      if (visible > mostVisible) {
        mostVisible = visible
        current = index + 1
      }
    })
    setCurrentPage(current)
  }

  /** Rescales the content, keeping the point at the given viewport offset where it is. */
  function rescale(anchorX: number, anchorY: number) {
    const scroll = scrollRef.current
    const content = contentRef.current
    if (!scroll || !content || fitScaleRef.current === 0) return
    const previous = scaleRef.current
    const next = fitScaleRef.current * zoomRef.current
    /** Content narrower than the viewport is centered. */
    const inline = inlinePadding()
    const contentLeft = (scale: number) =>
      Math.max(inline, (scroll.clientWidth - contentWidth * scale) / 2)
    const left = scroll.scrollLeft + anchorX - contentLeft(previous)
    const top = scroll.scrollTop + anchorY - PAGED_VIEW_PADDING

    content.style.zoom = String(next)
    scaleRef.current = next
    scroll.scrollLeft = (left * next) / previous + contentLeft(next) - anchorX
    scroll.scrollTop = (top * next) / previous + PAGED_VIEW_PADDING - anchorY
    trackCurrentPage()
  }

  const zoomTo = useCallback(
    (nextZoom: number, anchorX?: number, anchorY?: number) => {
      const scroll = scrollRef.current
      if (!scroll) return
      zoomRef.current = nextZoom
      setZoom(nextZoom)
      rescale(anchorX ?? scroll.clientWidth / 2, anchorY ?? scroll.clientHeight / 2)
    },
    [contentWidth]
  )

  const goToPage = useCallback((page: number) => {
    const scroll = scrollRef.current
    const target = pageElements()[page - 1]
    if (!scroll || !target) return
    scroll.scrollTop = target.offsetTop * scaleRef.current + PAGED_VIEW_PADDING - PAGE_JUMP_MARGIN
    jumpRef.current = { page, scrollTop: scroll.scrollTop }
    setCurrentPage(page)
  }, [])

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const content = contentRef.current
    if (!scroll || !content) return
    content.style.width = `${contentWidth}px`
    /** A jump belongs to the pages it was made in. */
    jumpRef.current = null
    const fitToPanel = () => {
      const width = scroll.clientWidth - 2 * inlinePadding()
      /** A hidden panel measures zero; the reader's place has to survive it. */
      if (width <= 0) return
      fitScaleRef.current = width / contentWidth
      setFitScale(fitScaleRef.current)
      rescale(scroll.clientWidth / 2, PAGED_VIEW_PADDING)
    }
    fitToPanel()
    const observer = new ResizeObserver(fitToPanel)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [contentWidth, pagesVersion])

  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const unbindZoom = bindPreviewWheelZoom(scroll, (event) => {
      const rect = scroll.getBoundingClientRect()
      zoomTo(
        zoomPreviewByWheel(zoomRef.current, event),
        event.clientX - rect.left,
        event.clientY - rect.top
      )
    })
    scroll.addEventListener('scroll', trackCurrentPage, { passive: true })
    return () => {
      unbindZoom()
      scroll.removeEventListener('scroll', trackCurrentPage)
    }
  }, [zoomTo])

  const toolbar = useMemo(
    () => ({
      navigation: {
        current: currentPage,
        total: pageCount,
        label: 'page',
        onPrevious: () => goToPage(currentPage - 1),
        onNext: () => goToPage(currentPage + 1),
      },
      zoom: {
        label: `${Math.round(zoom * 100)}%`,
        canZoomOut: zoom > PREVIEW_ZOOM_MIN,
        canZoomIn: zoom < PREVIEW_ZOOM_MAX,
        onReset: () => zoomTo(1),
        onZoomOut: () => zoomTo(zoomPreviewOut(zoom)),
        onZoomIn: () => zoomTo(zoomPreviewIn(zoom)),
      },
    }),
    [currentPage, pageCount, zoom, goToPage, zoomTo]
  )

  return {
    scrollRef,
    contentRef,
    /** CSS px on screen per content px; 0 until the panel is first measured. */
    scale: fitScale * zoom,
    goToPage,
    toolbar,
  }
}
