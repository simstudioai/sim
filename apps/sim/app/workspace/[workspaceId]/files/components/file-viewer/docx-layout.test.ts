import { describe, expect, it } from 'vitest'
import {
  type LayoutUnit,
  layOutPages,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-layout'

/** Units one after another, with the given heights, on pages with 100px for the body. */
function stack(heights: number[], settings: Record<number, Partial<LayoutUnit>> = {}) {
  let top = 0
  return heights.map((height, index) => {
    const unit = {
      top,
      bottom: top + height,
      pageSpace: 100,
      repeated: 0,
      startsPage: false,
      endsPage: false,
      keepWithNext: false,
      ...settings[index],
    }
    top += height
    return unit
  })
}

describe('layOutPages', () => {
  it('gives a unit taller than a page a page of its own', () => {
    expect(layOutPages(stack([40, 150, 40]))).toEqual([1, 2])
  })

  it('keeps a chain of units kept with the next one together, unless it fills its page', () => {
    const kept = { keepWithNext: true }
    expect(layOutPages(stack([40, 20, 20, 40], { 1: kept, 2: kept }))).toEqual([1])
    expect(layOutPages(stack([40, 40, 40], { 0: kept, 1: kept }))).toEqual([2])
  })

  it('lets units kept together part when they do not fit on one page', () => {
    expect(layOutPages(stack([40, 20, 90], { 1: { keepWithNext: true } }))).toEqual([2])
  })

  it('counts from the units that start or end a page by themselves', () => {
    expect(
      layOutPages(
        stack([60, 30, 80, 30, 60, 50], { 1: { endsPage: true }, 4: { startsPage: true } })
      )
    ).toEqual([3, 5])
  })

  it('leaves room for the header rows a table repeats on the page a row starts', () => {
    expect(layOutPages(stack([30, 60, 60, 30], { 2: { repeated: 30 } }))).toEqual([2, 3])
  })
})
