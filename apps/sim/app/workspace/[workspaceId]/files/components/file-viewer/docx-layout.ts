import type {
  BlockFlow,
  PageStart,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-pagination'

/**
 * The class docx-preview gives the draft in place of `docx`. Its styles then match only the draft,
 * never a document already shown in the same host.
 */
export const DRAFT_CLASS_NAME = 'docx-draft'

/**
 * A piece of the body that pages are cut between: a paragraph, or a row of a table. Positions are
 * CSS px down one column that runs through the whole document, the sections one after another.
 */
export interface LayoutUnit {
  /** Where its space starts: the end of the unit before it, or the top of its section's body. */
  top: number
  /** Where the page has to reach to hold it, its space after included. */
  bottom: number
  /** The height a page of its section has for the body, between header and footer. */
  pageSpace: number
  /** Height it needs above it when it starts a page: the header rows its table repeats there. */
  repeated: number
  startsPage: boolean
  endsPage: boolean
  keepWithNext: boolean
}

/**
 * The units that start a page because the ones before them fill it. A unit that is taller than a
 * page gets one of its own, which grows to hold it. A unit kept with the next one moves to the next
 * page with it, unless that would leave its page empty or the units kept together do not fit on a
 * page, where Word lets them part.
 */
export function layOutPages(units: LayoutUnit[]): number[] {
  const starts: number[] = []
  /** The first unit of the page being filled, or -1 before any page starts. */
  let first = -1
  const overflows = (from: number, to: number) =>
    units[to].bottom - units[from].top + units[from].repeated > units[from].pageSpace
  units.forEach((unit, index) => {
    if (first < 0 || unit.startsPage) {
      first = index
    } else if (overflows(first, index)) {
      let start = index
      while (start > first && units[start - 1].keepWithNext) start--
      if (start === first || overflows(start, index)) start = index
      starts.push(start)
      first = start
    }
    if (unit.endsPage) first = -1
  })
  return starts
}

interface MeasuredUnit extends LayoutUnit {
  at: PageStart
}

/**
 * Lays out `draft`, rendered as `DRAFT_CLASS_NAME`, in `host`, out of sight, and returns where its
 * pages fill up.
 */
export async function measurePageStarts(
  draft: DocumentFragment,
  host: HTMLElement,
  flow: BlockFlow[]
): Promise<PageStart[]> {
  const frame = document.createElement('div')
  frame.inert = true
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: 'max-content',
    height: '0',
    overflow: 'hidden',
    visibility: 'hidden',
  })
  frame.append(draft)
  host.append(frame)
  try {
    /** Laying the text out starts loading the fonts it uses; it is measured once they are in. */
    void frame.offsetHeight
    await document.fonts?.ready
    const units = measureUnits(frame, flow)
    return units ? layOutPages(units).map((index) => units[index].at) : []
  } finally {
    frame.remove()
  }
}

/** Distance from the top of `ancestor`, which is the offset parent of `element` or one above it. */
function offsetWithin(element: HTMLElement, ancestor: HTMLElement): number {
  let top = 0
  for (let node: Element | null = element; node && node !== ancestor; ) {
    if (!(node instanceof HTMLElement)) return Number.NaN
    top += node.offsetTop
    node = node.offsetParent
  }
  return top
}

const RENDERED_TAG: Record<string, string> = { paragraph: 'P', table: 'TABLE' }

/**
 * Reads the units from a draft that docx-preview rendered with one page per section and no page
 * breaks, so its blocks are the body's blocks, in order. All reads, so the layout is computed once.
 * Returns `null` when the draft does not match the body.
 */
function measureUnits(frame: HTMLElement, flow: BlockFlow[]): MeasuredUnit[] | null {
  const units: MeasuredUnit[] = []
  let block = 0
  let end = 0
  for (const page of frame.querySelectorAll<HTMLElement>(`section.${DRAFT_CLASS_NAME}`)) {
    const article = page.querySelector<HTMLElement>(':scope > article')
    if (!article) continue
    const pageStyle = getComputedStyle(page)
    const footer = page.querySelector<HTMLElement>(':scope > footer')
    /** The footer starts at its distance from the edge, past the bottom margin when it is tall. */
    const footerTop = footer
      ? footer.offsetHeight + Number.parseFloat(getComputedStyle(footer).marginBottom)
      : 0
    const bodyBottom =
      Number.parseFloat(pageStyle.minHeight) -
      Number.parseFloat(pageStyle.paddingBottom) -
      Math.max(0, footerTop)
    const bodyTop = article.offsetTop
    const pageSpace = bodyBottom > bodyTop ? bodyBottom - bodyTop : Number.POSITIVE_INFINITY
    /** Columns put later blocks beside earlier ones, so the section is kept whole. */
    const inColumns = Number.parseInt(getComputedStyle(article).columnCount, 10) > 1
    const shift = end - bodyTop

    for (const element of article.children) {
      while (block < flow.length && !RENDERED_TAG[flow[block].type]) block++
      const blockFlow = flow[block]
      if (!(element instanceof HTMLElement) || element.tagName !== RENDERED_TAG[blockFlow?.type]) {
        return null
      }
      const top = shift + offsetWithin(element, page)
      const bottom = inColumns ? shift + bodyTop + article.offsetHeight : top + element.offsetHeight
      /** The body holds the space after its last block too, so a page has to fit it. */
      const after = Number.parseFloat(getComputedStyle(element).marginBottom) || 0
      const rows = element instanceof HTMLTableElement && !inColumns ? element.rows : []
      if (rows.length > 1) {
        const { headerRows } = blockFlow
        let repeated = 0
        Array.from(rows).forEach((row, index) => {
          /** The header rows end where the first row after them starts. */
          if (headerRows > 0 && index === headerRows) repeated = end - top
          const isLast = index === rows.length - 1
          const rowBottom = isLast ? bottom : top + offsetWithin(row, element) + row.offsetHeight
          units.push({
            top: end,
            bottom: isLast ? rowBottom + after : rowBottom,
            pageSpace,
            repeated: index < headerRows ? 0 : repeated,
            startsPage: index === 0 && blockFlow.startsPage,
            endsPage: false,
            keepWithNext: index < headerRows,
            at: { block, row: index },
          })
          end = Math.max(end, rowBottom)
        })
      } else {
        const { startsPage, endsPage, keepWithNext } = blockFlow
        units.push({
          top: end,
          bottom: bottom + after,
          pageSpace,
          repeated: 0,
          startsPage,
          endsPage,
          keepWithNext,
          at: { block },
        })
        end = Math.max(end, bottom)
      }
      block++
    }
  }
  return units
}
