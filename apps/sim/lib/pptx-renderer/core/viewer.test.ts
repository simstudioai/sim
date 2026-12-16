/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'
import { PptxViewer } from '@/lib/pptx-renderer/core/viewer'
import type { PresentationData } from '@/lib/pptx-renderer/model/presentation'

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
