import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { registry } from '@sim/emcn/registry'
import { bindWheelZoom } from '@/components/file-viewer/preview-wheel'

/** Every preview's zoom levels, in percent; the wheel and a pinch reach any value between the ends. */
export const ZOOM_PRESETS: readonly number[] = [25, 50, 75, 100, 125, 150, 200, 300, 400]

/** The furthest a preview zooms in, unless what it draws needs more to be read. */
export const ZOOM_MAX = ZOOM_PRESETS[ZOOM_PRESETS.length - 1]

const ZOOM_WHEEL_SENSITIVITY = 0.005

/** The percent a zooming wheel event or pinch moves `percent` to. */
export function wheelZoomPercent(percent: number, event: WheelEvent, max = ZOOM_MAX): number {
  const next = percent * Math.exp(-event.deltaY * ZOOM_WHEEL_SENSITIVITY)
  return Math.min(Math.max(next, ZOOM_PRESETS[0]), max)
}

/** What every document marks its pages with, slides included. */
const PAGE_SELECTOR = '[data-page]'

/** The page at a height of the screen, or the one above it where that falls between two. */
function pageAt(frame: HTMLElement, y: number): Element | null {
  let found: Element | null = null
  for (const page of frame.querySelectorAll(PAGE_SELECTOR)) {
    if (found && page.getBoundingClientRect().top > y) break
    found = page
  }
  return found
}

/**
 * How far a point on a page moves as the page is redrawn, along one axis. The gaps between pages keep
 * their size, so a point in one moves with the page's nearest edge.
 */
function shiftOf(point: number, from: number, size: number, to: number, nextSize: number): number {
  const share = Math.min(Math.max((point - from) / size, 0), 1)
  return to + share * nextSize - (from + share * size)
}

/** How long a document's width rests before what was drawn for the last one is drawn again. */
const WIDTH_SETTLE_MS = 200

/**
 * The width a document's pages are drawn at. At 100% that is the page's own column, so every page
 * ends on the page's margins whatever size it was made at; a zoom is a percent of it. The width is set
 * on `frame` as `--document-width`, from which CSS scales each page (document-frame.module.css), and
 * handed to `draw` for pages that scale themselves. Through a zoom the page under the pointer, or in
 * the middle, holds still, and through a resize the one at the top does.
 */
export function useDocumentZoom(frame: HTMLElement | null, draw?: (width: number) => void) {
  /** Unrounded, so a pinch's small steps add up instead of rounding away. */
  const percentRef = useRef(100)
  const columnRef = useRef(0)
  const widthRef = useRef(0)
  const [percent, setPercent] = useState(100)
  const [settledWidth, setSettledWidth] = useState(0)
  const settlingRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  /** Scales the pages, keeping what is under a point of the frame under that point. */
  const scale = (target: HTMLElement, anchorX: number, anchorY: number) => {
    const width = (columnRef.current * percentRef.current) / 100
    if (width === widthRef.current) return
    const { left, top } = target.getBoundingClientRect()
    const x = left + anchorX
    const y = top + anchorY
    const page = pageAt(target, y)
    const before = page?.getBoundingClientRect()
    target.style.setProperty('--document-width', String(width))
    draw?.(width)
    const after = page?.getBoundingClientRect()
    if (before && after) {
      target.scrollLeft += shiftOf(x, before.left, before.width, after.left, after.width)
      target.scrollTop += shiftOf(y, before.top, before.height, after.top, after.height)
    }
    clearTimeout(settlingRef.current)
    if (widthRef.current === 0) setSettledWidth(width)
    else settlingRef.current = setTimeout(() => setSettledWidth(width), WIDTH_SETTLE_MS)
    widthRef.current = width
  }

  const zoomTo = (target: HTMLElement, next: number, anchorX: number, anchorY: number) => {
    percentRef.current = next
    setPercent(Math.round(next))
    scale(target, anchorX, anchorY)
  }

  const onWheelZoom = useEffectEvent((target: HTMLElement, event: WheelEvent) => {
    const { left, top } = target.getBoundingClientRect()
    zoomTo(
      target,
      wheelZoomPercent(percentRef.current, event),
      event.clientX - left,
      event.clientY - top
    )
  })
  const onResize = useEffectEvent((target: HTMLElement, available: number) => {
    /** A hidden pane measures nothing, and its pages keep the width they had. */
    if (available <= 0) return
    columnRef.current = Math.min(available, registry.sizePage)
    scale(target, target.clientWidth / 2, 0)
  })
  useEffect(() => {
    if (!frame) return
    const unbind = bindWheelZoom(frame, (event) => onWheelZoom(frame, event))
    const observer = new ResizeObserver(([entry]) => onResize(frame, entry.contentRect.width))
    observer.observe(frame)
    return () => {
      unbind()
      observer.disconnect()
      clearTimeout(settlingRef.current)
      /** The next frame, as after an error, has no width until it is measured. */
      widthRef.current = 0
    }
  }, [frame])

  return {
    percent,
    widthRef,
    /** The width once it rests, for pages whose drawing has a resolution. */
    settledWidth,
    onChange: (next: number) => {
      if (frame) zoomTo(frame, next, frame.clientWidth / 2, frame.clientHeight / 2)
    },
    /** The page in the middle whole, with the frame's own space above and below it, never past 100%. */
    onFit: () => {
      if (!frame) return
      const middle = frame.clientHeight / 2
      const page = pageAt(frame, frame.getBoundingClientRect().top + middle)
      if (!page) return
      const room = frame.clientHeight - 2 * Number.parseFloat(getComputedStyle(frame).paddingTop)
      const fit = (percentRef.current * room) / page.getBoundingClientRect().height
      zoomTo(frame, Math.min(Math.max(fit, ZOOM_PRESETS[0]), 100), frame.clientWidth / 2, middle)
      page.scrollIntoView({ block: 'start', inline: 'center' })
    },
  }
}

/** How a reader moves a document, as opposed to a step's own scroll. */
const READER_EVENTS = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const

/** How long a document lies still before its scroll counts as over. */
const SCROLL_SETTLE_MS = 150

/** The page with the largest part of itself in view, the first of equals, or the last at the end. */
function pageInView(frame: HTMLElement, pages: NodeListOf<Element>): number {
  if (frame.scrollTop > 0 && frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 1)
    return pages.length
  const { top, bottom } = frame.getBoundingClientRect()
  let best = 0
  let bestShare = 0
  pages.forEach((page, index) => {
    const rect = page.getBoundingClientRect()
    const share = (Math.min(rect.bottom, bottom) - Math.max(rect.top, top)) / rect.height
    if (share > bestShare) {
      best = index
      bestShare = share
    }
  })
  return best + 1
}

/**
 * A scrolling document's pages: the one in view, and a step to another. A page stepped to stays current until the reader moves the document, since one
 * near its end, or beside others in view, never becomes the page a scroll position points at.
 */
export function useDocumentPages(frame: HTMLElement | null, total: number) {
  const [current, setCurrent] = useState(1)
  const steppedRef = useRef(false)
  const settlingRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const track = useEffectEvent((target: HTMLElement) => {
    const pages = target.querySelectorAll(PAGE_SELECTOR)
    if (!steppedRef.current && pages.length > 0) setCurrent(pageInView(target, pages))
  })
  /** The browser's find moves the document too: a scroll that ends off the page was not the step's. */
  const settle = useEffectEvent((target: HTMLElement) => {
    if (!steppedRef.current) return
    const page = target.querySelectorAll(PAGE_SELECTOR)[current - 1]
    if (page) {
      const rect = page.getBoundingClientRect()
      const { top, bottom } = target.getBoundingClientRect()
      if (rect.bottom > top && rect.top < bottom) return
    }
    steppedRef.current = false
    track(target)
  })
  useEffect(() => {
    if (!frame) return
    const onScroll = () => {
      track(frame)
      clearTimeout(settlingRef.current)
      settlingRef.current = setTimeout(() => settle(frame), SCROLL_SETTLE_MS)
    }
    const release = () => {
      steppedRef.current = false
    }
    frame.addEventListener('scroll', onScroll, { passive: true })
    for (const type of READER_EVENTS) frame.addEventListener(type, release, { passive: true })
    return () => {
      clearTimeout(settlingRef.current)
      frame.removeEventListener('scroll', onScroll)
      for (const type of READER_EVENTS) frame.removeEventListener(type, release)
    }
  }, [frame])

  return {
    current: Math.min(current, total),
    total,
    onChange: (page: number) => {
      clearTimeout(settlingRef.current)
      steppedRef.current = true
      setCurrent(page)
      frame
        ?.querySelectorAll(PAGE_SELECTOR)
        [page - 1]?.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'nearest' })
    },
  }
}
