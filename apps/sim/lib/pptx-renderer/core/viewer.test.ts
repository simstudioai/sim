/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'
import { PptxViewer } from '@/lib/pptx-renderer/core/viewer'
import type { PresentationData } from '@/lib/pptx-renderer/model/presentation'

vi.mock('@/lib/pptx-renderer/renderer/slide-renderer', () => ({
  renderSlide: () => ({ element: document.createElement('section'), dispose: () => {} }),
}))

/** A deck with no slides: what is under test is when renders run, not what they draw. */
const EMPTY_DECK = { width: 960, height: 540, slides: [] } as unknown as PresentationData

async function openDeck() {
  const container = document.createElement('div')
  const viewer = new PptxViewer(container)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  viewer.load(EMPTY_DECK)
  await viewer.renderList()
  return { viewer, container }
}

describe('PptxViewer render queue', () => {
  it('runs one render for every zoom requested while another is in progress', async () => {
    const { viewer } = await openDeck()
    const renderedZooms: number[] = []
    const whileRendering: Promise<void>[] = []
    viewer.on('renderstart', () => {
      renderedZooms.push(Math.round(viewer.zoomPercent))
      if (renderedZooms.length > 1) return
      for (const zoom of [120, 130, 140]) whileRendering.push(viewer.setZoom(zoom))
    })

    await viewer.setZoom(110)
    await Promise.all(whileRendering)

    expect(whileRendering).toHaveLength(3)
    expect(renderedZooms).toEqual([110, 140])
  })

  it('renders again after a render fails, and reports the failure to its caller', async () => {
    const { viewer, container } = await openDeck()
    vi.spyOn(container, 'clientWidth', 'get').mockImplementationOnce(() => {
      throw new Error('layout failed')
    })
    const renderStarted = vi.fn()

    await expect(viewer.setZoom(110)).rejects.toThrow('layout failed')
    viewer.on('renderstart', renderStarted)
    await viewer.setZoom(120)

    expect(renderStarted).toHaveBeenCalledTimes(1)
  })
})

/**
 * A windowed list of 20 slides 800px wide, with the browser's observers in hand. jsdom has no layout,
 * so the panel is given a height and stops scrolling at the end of its slides.
 */
async function openLongDeck({ hidden = false } = {}) {
  const resizeCallbacks = new Set<() => void>()
  let width = 800
  let widthInFrame = width
  vi.stubGlobal(
    'ResizeObserver',
    class {
      callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }
      observe() {
        resizeCallbacks.add(this.callback)
      }
      disconnect() {
        resizeCallbacks.delete(this.callback)
      }
    }
  )
  const observers: {
    callback: IntersectionObserverCallback
    targets: Set<Element>
    margin?: string
  }[] = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      targets = new Set<Element>()
      constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
        observers.push({ callback, targets: this.targets, margin: options.rootMargin })
      }
      observe(target: Element) {
        this.targets.add(target)
      }
      disconnect() {
        this.targets.clear()
      }
    }
  )
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    width = widthInFrame
    callback(0)
    return 1
  })

  const scroller = document.createElement('div')
  const container = document.createElement('div')
  container.style.visibility = hidden ? 'hidden' : 'visible'
  scroller.append(container)
  const panel = { height: 600 }
  Object.defineProperty(scroller, 'clientHeight', { get: () => panel.height })
  vi.spyOn(container, 'clientWidth', 'get').mockImplementation(() => width)
  const viewer = new PptxViewer(container, { scrollContainer: scroller })
  viewer.load({ width: 1600, height: 900, slides: Array(20).fill({}) } as PresentationData)
  await viewer.renderList({ windowed: true })

  const slideAt = (index: number) =>
    container.querySelector(`[data-slide-index="${index}"]`) as HTMLElement
  const slideTop = (index: number) => {
    const slide = slideAt(0).firstElementChild as HTMLElement
    return (
      index *
      (Number.parseFloat(slide.style.height) + Number.parseFloat(slideAt(0).style.marginBottom))
    )
  }
  let scrollTop = 0
  const reachable = (top: number) => Math.min(top, Math.max(0, slideTop(20) - panel.height))
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => Math.max(slideTop(20), panel.height) },
    scrollTop: {
      get: () => (scrollTop = reachable(scrollTop)),
      set: (top: number) => {
        scrollTop = reachable(top)
      },
    },
  })
  for (let index = 0; index < 20; index++) {
    slideAt(index).scrollIntoView = () => {
      scroller.scrollTop = slideTop(index)
    }
  }

  return {
    viewer,
    scroller,
    panel,
    slideAt,
    slideTop,
    /** `inFrame` is the width by the next frame, when the slides are resized: 0 once hidden. */
    resize(nextWidth: number, inFrame = nextWidth) {
      width = nextWidth
      widthInFrame = inFrame
      for (const callback of resizeCallbacks) callback()
    },
    /** How far past the panel slides are drawn, for each observer made so far to draw them. */
    drawAheadMargins: () => observers.flatMap(({ margin }) => margin ?? []),
    showMostOf(index: number) {
      const item = slideAt(index)
      for (const { callback, targets } of observers) {
        const target = [...targets].find(
          (element) => element === item || element.parentElement === item
        )
        if (!target) continue
        const entry = { target, isIntersecting: true, intersectionRatio: 1 }
        callback([entry as IntersectionObserverEntry], {} as IntersectionObserver)
      }
    },
  }
}

describe('PptxViewer resize', () => {
  it('keeps the reader at the same place in the deck', async () => {
    const { scroller, resize } = await openLongDeck()
    scroller.scrollTop = 4000

    resize(400)

    expect(scroller.scrollTop).toBe(2000)
  })

  it('returns to the same place after widths at which the deck is too short to reach it', async () => {
    const { scroller, panel, resize } = await openLongDeck()
    scroller.scrollTop = 8200

    for (const width of [20, 0, 400]) resize(width)
    expect(scroller.scrollTop).toBeLessThan(4100)
    panel.height = 900
    resize(800)

    expect(scroller.scrollTop).toBeCloseTo(8200)
  })

  it('resizes from where the reader scrolled to since the deck was too short', async () => {
    const { scroller, resize } = await openLongDeck()
    scroller.scrollTop = 8700
    resize(400)

    scroller.scrollTop = 1000
    resize(800)

    expect(scroller.scrollTop).toBe(2000)
  })

  it('resizes from what a zoom left on screen, not from where the reader was before it', async () => {
    const { viewer, scroller, resize } = await openLongDeck()
    scroller.scrollTop = 4000
    resize(20)

    await viewer.setZoom(50)
    resize(800)

    expect(scroller.scrollTop).toBe(0)
  })

  it('brings up a slide jumped to near the end once the deck is long enough', async () => {
    const { viewer, scroller, slideTop, resize } = await openLongDeck()
    resize(200)
    await viewer.goToSlide(18)
    expect(scroller.scrollTop).toBeLessThan(slideTop(18))

    resize(800)

    expect(scroller.scrollTop).toBeCloseTo(slideTop(18))
  })

  it('resizes once shown again when the panel was hidden before the next frame', async () => {
    const { scroller, resize } = await openLongDeck()
    scroller.scrollTop = 4000

    resize(400, 0)
    resize(400)

    expect(scroller.scrollTop).toBe(2000)
  })

  it('draws the slides scrolled to afterwards at the new size', async () => {
    const { slideAt, resize, showMostOf } = await openLongDeck()

    resize(400)
    showMostOf(10)

    expect(slideAt(10).querySelector('section')?.style.transform).toBe('scale(0.25)')
  })

  it('draws further ahead once the panel is taller, with no new observer while only its width changes', async () => {
    const { panel, resize, drawAheadMargins } = await openLongDeck()

    for (const width of [700, 600, 500]) resize(width)
    expect(drawAheadMargins()).toEqual(['900px 0px'])

    panel.height = 1000
    resize(500)
    expect(drawAheadMargins()).toEqual(['900px 0px', '1500px 0px'])
  })

  it('keeps a slide jumped to current when a neighbour fills more of the viewport', async () => {
    const { viewer, resize, showMostOf } = await openLongDeck()
    await viewer.goToSlide(19)

    resize(400)
    showMostOf(18)

    expect(viewer.currentSlideIndex).toBe(19)
  })

  it('leaves the scroll alone while it waits, hidden, to replace the deck being read', async () => {
    const { scroller, resize } = await openLongDeck({ hidden: true })
    scroller.scrollTop = 1000

    resize(400)

    expect(scroller.scrollTop).toBe(1000)
  })
})
