import { useEffect, useEffectEvent, useRef, useState } from 'react'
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

/**
 * An element's box on the screen. A browser without `currentCSSZoom` (Safari before 26.4) measures an
 * element inside a CSS zoom in that zoom's own units.
 */
function screenRect(element: Element): DOMRect {
  const { x, y, width, height } = element.getBoundingClientRect()
  let zoom = 1
  if (!('currentCSSZoom' in Element.prototype)) {
    for (let node: Element | null = element; node; node = node.parentElement)
      zoom *= Number.parseFloat(getComputedStyle(node).zoom) || 1
  }
  return new DOMRect(x * zoom, y * zoom, width * zoom, height * zoom)
}

/** Redraws `content` at a new scale, keeping what is under a point of `frame` under that point. */
export function scaleAroundPoint(
  frame: HTMLElement,
  content: HTMLElement,
  anchorX: number,
  anchorY: number,
  draw: () => void
) {
  const frameRect = frame.getBoundingClientRect()
  const x = frameRect.left + anchorX
  const y = frameRect.top + anchorY
  const before = screenRect(content)
  const ratioX = before.width > 0 ? (x - before.left) / before.width : 0
  const ratioY = before.height > 0 ? (y - before.top) / before.height : 0
  draw()
  const after = screenRect(content)
  frame.scrollLeft += after.left + ratioX * after.width - x
  frame.scrollTop += after.top + ratioY * after.height - y
}

/**
 * A scrolling document's zoom, in percent of its own size: what to show, and a setter that scales
 * around the middle of the frame, as Ctrl/Cmd+wheel and a pinch scale around the pointer. `draw`
 * applies a percent with the point at (`anchorX`, `anchorY`) of the frame held in place.
 */
export function useDocumentZoom(
  frame: HTMLElement | null,
  draw: (percent: number, anchorX: number, anchorY: number) => void
) {
  /** Unrounded, so a pinch's small steps add up instead of rounding away. */
  const percentRef = useRef(100)
  const [percent, setPercent] = useState(100)

  const apply = (next: number, anchorX: number, anchorY: number) => {
    draw(next, anchorX, anchorY)
    percentRef.current = next
    setPercent(Math.round(next))
  }

  const onWheelZoom = useEffectEvent((target: HTMLElement, event: WheelEvent) => {
    const rect = target.getBoundingClientRect()
    apply(
      wheelZoomPercent(percentRef.current, event),
      event.clientX - rect.left,
      event.clientY - rect.top
    )
  })
  useEffect(() => {
    if (!frame) return
    return bindWheelZoom(frame, (event) => onWheelZoom(frame, event))
  }, [frame])

  return {
    percent,
    percentRef,
    onChange: (next: number) => {
      if (frame) apply(next, frame.clientWidth / 2, frame.clientHeight / 2)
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
    const rect = screenRect(page)
    const share = (Math.min(rect.bottom, bottom) - Math.max(rect.top, top)) / rect.height
    if (share > bestShare) {
      best = index
      bestShare = share
    }
  })
  return best + 1
}

/**
 * A scrolling document's pages, the elements of `frame` that match `selector`: the one in view, and a
 * step to another. A page stepped to stays current until the reader moves the document, since one
 * near its end, or beside others in view, never becomes the page a scroll position points at.
 */
export function useDocumentPages(frame: HTMLElement | null, total: number, selector: string) {
  const [current, setCurrent] = useState(1)
  const steppedRef = useRef(false)
  const settlingRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const track = useEffectEvent((target: HTMLElement) => {
    const pages = target.querySelectorAll(selector)
    if (!steppedRef.current && pages.length > 0) setCurrent(pageInView(target, pages))
  })
  /** The browser's find moves the document too: a scroll that ends off the page was not the step's. */
  const settle = useEffectEvent((target: HTMLElement) => {
    if (!steppedRef.current) return
    const page = target.querySelectorAll(selector)[current - 1]
    if (page) {
      const rect = screenRect(page)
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
        ?.querySelectorAll(selector)
        [page - 1]?.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'nearest' })
    },
  }
}
