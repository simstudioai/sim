import { forEachSearchOccurrence } from '@sim/utils/string'

/** How a surface's rendered text reads to find. */
export interface FindTextShape {
  /** Elements whose content find skips. */
  excluded: string
  /** Elements whose text stands apart from the text before and after them. */
  block: string
  /** Elements that stand in for content, so a match never joins the text on either side. */
  boundary: string
}

/**
 * Stands in for a boundary element, and separates blocks, in the searched text. Not whitespace,
 * which search folds together, so no query can match across it.
 */
export const FIND_TEXT_BOUNDARY = '\uffff'

/**
 * Finds `query` (case- and whitespace-insensitive) in the text rendered under `root`, as DOM ranges
 * that can span inline formatting but never two blocks. Reads the nodes without rewriting them, so
 * React-owned or library-owned markup stays untouched. Keeps the first `limit` occurrences.
 */
export function findTextRanges(
  root: Element,
  query: string,
  { excluded, block, boundary }: FindTextShape,
  limit: number
): Range[] {
  const nodes: { node: Text; start: number; offset: number; length: number }[] = []
  let text = ''
  let previousBlock: Element | null = null
  function visit(node: Node) {
    if (node instanceof Element) {
      if (node.matches(boundary)) {
        text += FIND_TEXT_BOUNDARY
        return
      }
      if (node.matches(excluded)) return
      if (node.tagName === 'BR') {
        text += '\n'
        return
      }
    }
    if (node instanceof Text) {
      const parentBlock = node.parentElement?.closest(block) ?? null
      if (!parentBlock && !node.data.trim()) return
      const offset = node.previousSibling?.nodeName === 'BR' && node.data.startsWith('\n') ? 1 : 0
      if (nodes.length && parentBlock !== previousBlock) text += FIND_TEXT_BOUNDARY
      previousBlock = parentBlock
      nodes.push({ node, start: text.length, offset, length: node.length - offset })
      text += node.data.slice(offset)
      return
    }
    for (const child of node.childNodes) visit(child)
  }
  visit(root)
  const ranges: Range[] = []
  let nodeIndex = 0
  forEachSearchOccurrence(text, query, (start, end) => {
    if (ranges.length >= limit) return
    while (nodeIndex + 1 < nodes.length && nodes[nodeIndex + 1].start <= start) nodeIndex++
    const first = nodes[nodeIndex]
    let endIndex = nodeIndex
    while (endIndex + 1 < nodes.length && nodes[endIndex + 1].start < end) endIndex++
    const last = nodes[endIndex]
    if (!first || !last || start >= first.start + first.length || end > last.start + last.length)
      return
    const range = document.createRange()
    range.setStart(first.node, start - first.start + first.offset)
    range.setEnd(last.node, end - last.start + last.offset)
    ranges.push(range)
  })
  return ranges
}

/** A find's two CSS highlights: every match, and the current one. */
interface FindHighlights {
  /** Null where the browser has no CSS Custom Highlight API. */
  all: Highlight | null
  current: Highlight | null
  /** Unregisters both, unless a newer find has already replaced them. */
  dispose: () => void
}

/**
 * Registers a find's highlights as `name` (every match) and `${name}-active` (the current one),
 * the names its `::highlight()` styles use. Name it `<surface>-find`: the `find-highlight` check
 * knows a find's highlights by that name.
 */
export function registerFindHighlights(name: string): FindHighlights {
  if (typeof Highlight === 'undefined') return { all: null, current: null, dispose: () => {} }
  const activeName = `${name}-active`
  const all = new Highlight()
  const current = new Highlight()
  CSS.highlights.set(name, all)
  CSS.highlights.set(activeName, current)
  return {
    all,
    current,
    dispose: () => {
      if (CSS.highlights.get(name) === all) CSS.highlights.delete(name)
      if (CSS.highlights.get(activeName) === current) CSS.highlights.delete(activeName)
    },
  }
}

/** Scrolls `viewport` so `rect`, a match's box on screen, sits at its vertical centre. */
export function centerRectVertically(viewport: Element, rect: DOMRect): void {
  const bounds = viewport.getBoundingClientRect()
  viewport.scrollTop += rect.top - bounds.top - viewport.clientHeight / 2 + rect.height / 2
}
