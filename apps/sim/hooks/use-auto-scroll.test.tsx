/** @vitest-environment jsdom */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAutoScroll } from '@/hooks/use-auto-scroll'

const VIEWPORT_HEIGHT = 600
const FRAME_MS = 16

/** The transcript's geometry; `scrollTop` clamps to it the way a browser does. */
const metrics = { contentHeight: 0, scrollTop: 0 }
const sizerObservers = new Set<ResizeObserverStub>()

class ResizeObserverStub {
  constructor(private readonly onResize: () => void) {}
  observe() {
    sizerObservers.add(this)
  }
  disconnect() {
    sizerObservers.delete(this)
  }
  notify() {
    this.onResize()
  }
}

let latest: ReturnType<typeof useAutoScroll>
let scroller: HTMLDivElement
let root: Root

function withTranscriptGeometry(el: HTMLDivElement): HTMLDivElement {
  if (el.dataset.geometry) return el
  el.dataset.geometry = 'set'
  Object.defineProperty(el, 'clientHeight', { get: () => VIEWPORT_HEIGHT })
  Object.defineProperty(el, 'scrollHeight', { get: () => metrics.contentHeight })
  Object.defineProperty(el, 'scrollTop', {
    get: () => metrics.scrollTop,
    set: (value: number) => {
      metrics.scrollTop = Math.max(0, Math.min(value, metrics.contentHeight - VIEWPORT_HEIGHT))
    },
  })
  scroller = el
  return el
}

function Transcript({ streaming, findOpen }: { streaming: boolean; findOpen: boolean }) {
  latest = useAutoScroll(streaming, findOpen)
  const { ref } = latest
  return (
    <div ref={(el) => ref(el && withTranscriptGeometry(el))}>
      <div />
    </div>
  )
}

function render(state: { streaming: boolean; findOpen?: boolean }) {
  act(() => root.render(<Transcript streaming={state.streaming} findOpen={!!state.findOpen} />))
}

function distanceFromBottom() {
  return metrics.contentHeight - metrics.scrollTop - VIEWPORT_HEIGHT
}

/** Streamed content lands below the fold and the sizer reports it. */
function grow(px: number) {
  metrics.contentHeight += px
  for (const observer of sizerObservers) observer.notify()
}

function frames(count: number) {
  act(() => vi.advanceTimersByTime(count * FRAME_MS))
}

function wheelUp(px: number) {
  scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -px }))
  metrics.scrollTop -= px
  scroller.dispatchEvent(new Event('scroll'))
}

describe('useAutoScroll', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'setTimeout',
        'clearTimeout',
        'performance',
      ],
    })
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    metrics.contentHeight = 3000
    metrics.scrollTop = metrics.contentHeight - VIEWPORT_HEIGHT
    sizerObservers.clear()
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
  })

  it('counts the latest content as in view while following glides after streamed growth', () => {
    render({ streaming: true })
    grow(400)

    expect(distanceFromBottom()).toBeGreaterThan(30)
    expect(latest.isAtLatest()).toBe(true)

    frames(60)
    expect(distanceFromBottom()).toBeLessThanOrEqual(1)
    expect(latest.isAtLatest()).toBe(true)
  })

  it('reports the user away when a stream ends after they scrolled up', () => {
    render({ streaming: true })
    wheelUp(200)

    render({ streaming: false })

    expect(latest.isAtLatest()).toBe(false)
  })

  it('reports the user away when they scroll up during the settle after a stream ends', () => {
    render({ streaming: true })
    grow(400)
    render({ streaming: false })
    expect(latest.isAtLatest()).toBe(true)

    wheelUp(200)

    expect(latest.isAtLatest()).toBe(false)
  })

  it('counts the latest content as in view while a glide outlasts the settle window', () => {
    render({ streaming: true })
    // A gap too long to close inside the window, as when frames were starved in a
    // background tab while the reply finished.
    grow(1_000_000)
    render({ streaming: false })

    // Just past the window's 900ms end (800ms settle + 100ms guard in use-auto-scroll.ts).
    frames(57)
    expect(distanceFromBottom()).toBeGreaterThan(30)
    expect(latest.isAtLatest()).toBe(true)

    frames(60)
    expect(distanceFromBottom()).toBeLessThanOrEqual(1)
  })

  it('leaves nothing gliding or pending after the transcript unmounts mid-stream', () => {
    render({ streaming: true })
    grow(1_000_000)

    act(() => root.render(<div />))
    const topAtUnmount = metrics.scrollTop
    frames(120)

    expect(metrics.scrollTop).toBe(topAtUnmount)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('follows streamed growth again after follow(), before any scroll reaches the bottom', () => {
    render({ streaming: true })
    wheelUp(800)
    grow(300)
    frames(5)
    expect(distanceFromBottom()).toBe(1100)

    act(() => latest.follow())
    frames(80)
    expect(distanceFromBottom()).toBeLessThanOrEqual(1)
    grow(300)
    frames(80)

    expect(distanceFromBottom()).toBeLessThanOrEqual(1)
  })

  it('leaves the position to find-in-chat when follow() runs while find is open', () => {
    render({ streaming: true })
    grow(400)
    render({ streaming: true, findOpen: true })
    const findPosition = metrics.scrollTop

    act(() => latest.follow())
    frames(80)

    expect(metrics.scrollTop).toBe(findPosition)
  })
})
