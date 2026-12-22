'use client'

import {
  type RefObject,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { locateOccurrences, type TextPiece } from '@/components/find-bar/text-occurrences'
import { focusFindInput, useFindShortcut } from '@/components/find-bar/use-find-shortcut'

/** Most matches a search keeps. */
const MATCH_LIMIT = 500
/** Stands in for an image, so a match never joins the text on either side of one. */
const BOUNDARY = '￿'

/** Which of the rendered text is searched, and how it reads. */
export interface FindText {
  /** Each part of the content find looks in; a match never spans two. */
  root: string
  /** What inside a root is skipped. */
  excluded: string
  /** Elements whose text stands apart from the text before and after them. */
  block: string
  /** Which end keeps its matches past the limit. Within a root the first are always kept. */
  keep: 'first' | 'last'
  /** The name its matches paint under; the active one adds `-active`. */
  highlight: string
}

/** A match by the searchable root it is in and its occurrence there, which streaming keeps stable. */
interface TextMatchIdentity {
  root: Element
  occurrence: number
}

interface TextMatch extends TextMatchIdentity {
  range: Range
}

interface FindTally {
  term: string
  index: number
  count: number
  truncated: boolean
}

/** Finds text in rendered nodes without rewriting what React owns. */
function rangesIn(root: Element, find: FindText, term: string, limit: number): Range[] {
  const nodes: Text[] = []
  const pieces: TextPiece[] = []
  let text = ''
  let previousBlock: Element | null = null
  function visit(node: Node) {
    if (node instanceof Element) {
      if (node.matches('img')) {
        text += BOUNDARY
        return
      }
      if (node.matches(find.excluded)) return
      if (node.tagName === 'BR') {
        /** A line that already ends in a space breaks there, so a term with one space spans both. */
        if (!/\s/.test(text.at(-1) ?? '')) text += '\n'
        return
      }
    }
    if (node instanceof Text) {
      const block = node.parentElement?.closest(find.block) ?? null
      if (!block && !node.data.trim()) return
      const skip = node.previousSibling?.nodeName === 'BR' && node.data.startsWith('\n') ? 1 : 0
      if (nodes.length && block !== previousBlock) text += '\n'
      previousBlock = block
      nodes.push(node)
      pieces.push({ start: text.length, skip, length: node.length - skip })
      text += node.data.slice(skip)
      return
    }
    for (const child of node.childNodes) visit(child)
  }
  visit(root)
  return locateOccurrences(text, pieces, term, limit).map(
    ({ first, startOffset, last, endOffset }) => {
      const range = document.createRange()
      range.setStart(nodes[first], startOffset)
      range.setEnd(nodes[last], endOffset)
      return range
    }
  )
}

function findMatches(content: Element, find: FindText, term: string) {
  const roots = Array.from(content.querySelectorAll(find.root))
  if (find.keep === 'last') roots.reverse()
  const found: TextMatch[][] = []
  let count = 0
  let truncated = false
  for (const root of roots) {
    const remaining = MATCH_LIMIT - count
    const ranges = rangesIn(root, find, term, remaining + 1)
    truncated = ranges.length > remaining
    const kept = ranges
      .slice(0, remaining)
      .map((range, occurrence) => ({ root, occurrence, range }))
    found.push(kept)
    count += kept.length
    if (truncated) break
  }
  if (find.keep === 'last') found.reverse()
  return { matches: found.flat(), truncated }
}

/** Whether a change can move a match, as one inside what find skips cannot. */
function changesText(record: MutationRecord, { root, excluded }: FindText): boolean {
  if (record.target instanceof Element) {
    const skipped = record.target.closest(excluded)
    if (skipped && record.target.closest(root)?.contains(skipped)) return false
  }
  if (record.type === 'characterData') return true
  return [...record.addedNodes, ...record.removedNodes].some(
    (node) => !(node instanceof Element && node.matches(excluded))
  )
}

/**
 * A range's box on the screen. A browser without `currentCSSZoom` (Safari before 26.4) measures text
 * inside a CSS zoom, as a document's page is, in that zoom's own units.
 */
function screenRect(range: Range): DOMRect {
  const { x, y, width, height } = range.getBoundingClientRect()
  let zoom = 1
  if (!('currentCSSZoom' in Element.prototype)) {
    for (let node = range.startContainer.parentElement; node; node = node.parentElement)
      zoom *= Number.parseFloat(getComputedStyle(node).zoom) || 1
  }
  return new DOMRect(x * zoom, y * zoom, width * zoom, height * zoom)
}

interface UseTextFindOptions {
  /** Describes the text; one constant per kind of content. */
  find: FindText
  /** What is open. Another one closes find. */
  scope?: string
  enabled: boolean
  /** Holds the content, whose rendered text find reads. */
  contentRef: RefObject<HTMLElement | null>
  /** The content's scroll viewport, which also takes focus back when the opener is gone. */
  viewportRef: RefObject<HTMLElement | null>
  /** Limits Cmd/Ctrl+F to presses inside it; without one the whole page's open find. */
  containerRef?: RefObject<HTMLElement | null>
}

/**
 * Find in rendered text: Cmd/Ctrl+F opens it, matches paint through the CSS Custom Highlight API,
 * and the active match scrolls to the middle of the viewport. It reads what is on the page, so text
 * that arrives while it is open joins the results.
 */
export function useTextFind({
  find,
  scope,
  enabled,
  contentRef,
  viewportRef,
  containerRef,
}: UseTextFindOptions) {
  const inputRef = useRef<HTMLInputElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const [openScope, setOpenScope] = useState(scope)
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState('')
  /** Pinned by identity, so a streaming reply rebuilding the matches keeps the same one active. */
  const [active, setActive] = useState<TextMatchIdentity | null>(null)
  const [tally, setTally] = useState<FindTally | null>(null)
  if (openScope !== scope) {
    setOpenScope(scope)
    // A pending chat adopting its id (undefined → id) is the same conversation.
    if (openScope !== undefined) {
      setIsOpen(false)
      setQuery('')
      setActive(null)
    }
  }
  const deferredQuery = useDeferredValue(query)
  const term = isOpen ? deferredQuery.trim() : ''
  const isStale = query !== deferredQuery
  /** Read by `step`: the matches the tally's index points into. */
  const matchesRef = useRef<readonly TextMatch[]>([])

  const open = useCallback(() => {
    if (document.activeElement instanceof HTMLElement && !inputRef.current) {
      restoreFocusRef.current = document.activeElement
    }
    setIsOpen(true)
  }, [])
  const onKeyDown = useFindShortcut({
    enabled,
    inputRef,
    containerRef,
    surfaceRef: viewportRef,
    onOpen: open,
  })

  const restoreFocus = useCallback(() => {
    const target = restoreFocusRef.current
    restoreFocusRef.current = null
    if (target?.isConnected) target.focus({ preventScroll: true })
    else viewportRef.current?.focus({ preventScroll: true })
  }, [viewportRef])
  const close = useCallback(() => {
    setIsOpen(false)
    setQuery('')
    setActive(null)
    restoreFocus()
  }, [restoreFocus])
  useLayoutEffect(() => {
    if (restoreFocusRef.current && document.activeElement === document.body) restoreFocus()
    else restoreFocusRef.current = null
  }, [scope, restoreFocus])
  const onQueryChange = useCallback((value: string) => {
    setQuery(value)
    setActive(null)
  }, [])
  const step = useCallback(
    (direction: 1 | -1) => {
      const matches = matchesRef.current
      if (!tally || !matches.length) return
      const target = matches[(tally.index + direction + matches.length) % matches.length]
      setActive({ root: target.root, occurrence: target.occurrence })
    },
    [tally]
  )

  useEffect(() => {
    const content = contentRef.current
    const scroller = viewportRef.current
    if (!term || !content || !scroller) return
    let revealed = false
    let frame = 0
    const all = typeof Highlight === 'undefined' ? null : new Highlight()
    const current = typeof Highlight === 'undefined' ? null : new Highlight()
    const activeHighlight = `${find.highlight}-active`
    if (all && current) {
      CSS.highlights.set(find.highlight, all)
      CSS.highlights.set(activeHighlight, current)
    }
    const paint = () => {
      const { matches, truncated } = findMatches(content, find, term)
      matchesRef.current = matches
      const pinned = active
        ? matches.findIndex(
            (match) => match.root === active.root && match.occurrence === active.occurrence
          )
        : -1
      const index = Math.max(0, pinned)
      const target = matches[index]
      all?.clear()
      current?.clear()
      for (const match of matches) all?.add(match.range)
      if (target) current?.add(target.range)
      setTally((previous) =>
        previous?.term === term &&
        previous.index === index &&
        previous.count === matches.length &&
        previous.truncated === truncated
          ? previous
          : { term, index, count: matches.length, truncated }
      )
      if (!target) return
      // Pinning re-runs this effect, which reveals the match it pinned.
      if (pinned < 0) {
        setActive({ root: target.root, occurrence: target.occurrence })
        return
      }
      if (revealed) return
      const rect = screenRect(target.range)
      if (!rect.height) return
      const bounds = scroller.getBoundingClientRect()
      scroller.scrollTop += rect.top - bounds.top - scroller.clientHeight / 2 + rect.height / 2
      if (rect.left < bounds.left || rect.right > bounds.right)
        scroller.scrollLeft += rect.left - bounds.left - scroller.clientWidth / 2 + rect.width / 2
      revealed = true
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(paint)
    }
    const observer = new MutationObserver((records) => {
      if (records.some((record) => changesText(record, find))) schedule()
    })
    observer.observe(content, { childList: true, characterData: true, subtree: true })
    schedule()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      if (CSS.highlights?.get(find.highlight) === all) CSS.highlights.delete(find.highlight)
      if (CSS.highlights?.get(activeHighlight) === current) CSS.highlights.delete(activeHighlight)
    }
  }, [find, term, active, contentRef, viewportRef])

  return {
    inputRef,
    isOpen,
    query,
    /** Holds the last tally while a new term is searched, so the count never blanks on typing. */
    results: term && tally ? tally : undefined,
    /** Stepping waits until the matches describe the typed term. */
    canStep: !isStale && tally?.term === term && tally.count > 0,
    onKeyDown,
    /** Opens find from a button, or returns to it while it is open. */
    onOpen: useCallback(() => {
      open()
      focusFindInput(inputRef)
    }, [open]),
    onQueryChange,
    step,
    close,
  }
}
