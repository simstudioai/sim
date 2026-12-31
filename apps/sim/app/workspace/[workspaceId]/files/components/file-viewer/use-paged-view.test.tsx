/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePagedView } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-paged-view'

const PAGE_HEIGHT = 900
const PAGE_GAP = 100
const PAGE_COUNT = 5
/** A 848px panel leaves 800px between its padding, so the content fits at a scale of 1. */
const CONTENT_WIDTH = 800
const PANEL = { width: 848, height: 1000 }

let container: HTMLDivElement
let root: Root
let view: ReturnType<typeof usePagedView>

interface ViewerProps {
  pageCount?: number
  contentWidth?: number
}

function Viewer({ pageCount = PAGE_COUNT, contentWidth = CONTENT_WIDTH }: ViewerProps) {
  view = usePagedView({ pageCount, contentWidth, pagesVersion: pageCount })
  return (
    <div ref={view.scrollRef} data-scroll>
      <div ref={view.contentRef}>
        {Array.from({ length: pageCount }, (_, index) => (
          <div key={index} data-page={index + 1} />
        ))}
      </div>
    </div>
  )
}

function scroller() {
  return container.querySelector<HTMLElement>('[data-scroll]') as HTMLElement
}

function scrollTo(top: number) {
  act(() => {
    scroller().scrollTop = top
    scroller().dispatchEvent(new Event('scroll'))
  })
}

/** Where a page's top edge sits in the viewport, from the scale the content is drawn at. */
function viewportTop(page: number) {
  const scale = Number(container.querySelector<HTMLElement>('[data-scroll] > div')?.style.zoom)
  return 24 + (page - 1) * (PAGE_HEIGHT + PAGE_GAP) * scale - scroller().scrollTop
}

/** jsdom has no layout: pages stack at fixed heights and the panel stops scrolling at its end. */
function stubLayout() {
  const pageOf = (element: HTMLElement) => Number(element.dataset.page)
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return (pageOf(this) - 1) * (PAGE_HEIGHT + PAGE_GAP)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(PAGE_HEIGHT)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(PANEL.width)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(PANEL.height)
  let scrollTop = 0
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => scrollTop)
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation((top) => {
    const end = PAGE_COUNT * (PAGE_HEIGHT + PAGE_GAP) * view.scale + 48 - PANEL.height
    scrollTop = Math.min(Math.max(0, top), Math.max(0, end))
  })
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  stubLayout()
  container = document.createElement('div')
  root = createRoot(container)
  act(() => root.render(<Viewer />))
})

afterEach(() => {
  act(() => root.unmount())
})

describe('usePagedView', () => {
  it('counts the page filling most of the viewport, not the next one to appear', () => {
    scrollTo(400)
    expect(view.toolbar.navigation.current).toBe(1)

    scrollTo(700)
    expect(view.toolbar.navigation.current).toBe(2)
  })

  it('moves to the top of the next page without changing the zoom', () => {
    act(() => view.toolbar.zoom.onZoomIn())
    const zoom = view.toolbar.zoom.label

    act(() => view.toolbar.navigation.onNext())

    expect(zoom).not.toBe('100%')
    expect(view.toolbar.zoom.label).toBe(zoom)
    expect(view.toolbar.navigation.current).toBe(2)
    expect(viewportTop(2)).toBeCloseTo(16)
  })

  it('counts a page jumped to that cannot reach the top, until the reader scrolls', () => {
    for (let zoomOut = 0; zoomOut < 4; zoomOut++) act(() => view.toolbar.zoom.onZoomOut())

    act(() => view.goToPage(5))
    act(() => void scroller().dispatchEvent(new Event('scroll')))
    expect(view.toolbar.navigation.current).toBe(5)

    scrollTo(0)
    expect(view.toolbar.navigation.current).toBe(1)
  })
  it('counts the pages that are there after others replace them', () => {
    for (let zoomOut = 0; zoomOut < 8; zoomOut++) act(() => view.toolbar.zoom.onZoomOut())
    act(() => view.goToPage(5))
    expect(view.toolbar.navigation.current).toBe(5)

    act(() => root.render(<Viewer pageCount={PAGE_COUNT + 1} />))
    /** The first page wholly in view, with the scroll still at the old end. */
    expect(view.toolbar.navigation.current).toBe(3)
  })

  it('keeps the page being read where it is when replacing pages are wider', () => {
    act(() => view.goToPage(3))

    act(() => root.render(<Viewer contentWidth={CONTENT_WIDTH * 2} />))

    expect(viewportTop(3)).toBeGreaterThan(0)
    expect(viewportTop(3)).toBeLessThanOrEqual(24)
    expect(view.toolbar.navigation.current).toBe(3)
  })
})
