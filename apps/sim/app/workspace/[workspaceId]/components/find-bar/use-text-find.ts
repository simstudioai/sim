'use client'

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import {
  findTextRanges,
  type FindTextShape,
} from '@/app/workspace/[workspaceId]/components/find-bar/text-ranges'
import {
  focusFindInput,
  useFindShortcut,
} from '@/app/workspace/[workspaceId]/components/find-bar/use-find-shortcut'

/** Most matches a search keeps, as in the Markdown editor and chat. */
const MATCH_LIMIT = 500
/** Typing settles for this long before the document is searched. */
const SEARCH_DELAY_MS = 150

/**
 * What every file's find hands the shared `FindBar`, whatever it searches: the term, the tally, and
 * the stepping. The Find button and Cmd/Ctrl+F both call `open`, so they behave the same everywhere.
 */
export interface FindController {
  isOpen: boolean
  query: string
  count: number
  currentIndex: number
  truncated: boolean
  /** The typed term has not been searched yet, so Enter searches it instead of stepping. */
  isStale: boolean
  inputRef: RefObject<HTMLInputElement | null>
  /** Opens the bar, or returns focus to it, with its term selected. */
  open: () => void
  setQuery: (query: string) => void
  /** Searches the typed term now, skipping the wait. A find that searches as it is typed has none. */
  submit?: () => void
  next: () => void
  prev: () => void
  /** Ends the search: term, highlights and active match all go. */
  close: () => void
}

/**
 * A paged document's text (a PDF's text layers, a Word document's pages). Find searches each page,
 * marked `data-page`, apart, so a match never spans two.
 */
const DOCUMENT_TEXT: FindTextShape & { root: string } = {
  root: '[data-page]',
  excluded: '[aria-hidden="true"], canvas, style, script, .annotationLayer',
  block: 'p, h1, h2, h3, h4, h5, h6, pre, li, td, th, [data-page]',
  boundary: 'img, svg',
}

/** The CSS highlight a document's matches paint under; the active one adds `-active`. */
const DOCUMENT_HIGHLIGHT = 'document-find'
const DOCUMENT_ACTIVE_HIGHLIGHT = `${DOCUMENT_HIGHLIGHT}-active`

/**
 * Paints a document's matches. Background only: a PDF's text layer is transparent over its drawing,
 * so coloring the text would print it twice. Set on each descendant, so the tints resolve on the
 * page, which keeps the light theme's (`globals.css`).
 */
export const DOCUMENT_FIND_HIGHLIGHT_CLASS =
  '[&_::highlight(document-find)]:bg-[var(--highlight-search)] [&_::highlight(document-find-active)]:bg-[var(--highlight-search-active)]'

/** A match by its root and its occurrence there, which a re-render of the root keeps stable. */
interface TextMatch {
  root: Element
  occurrence: number
  range: Range
}

interface FindTally {
  count: number
  index: number
  truncated: boolean
}

const EMPTY_TALLY: FindTally = { count: 0, index: 0, truncated: false }

/**
 * Every root's matches in document order, up to the limit. A root's ranges are searched once and
 * kept in `searchedRoots` until its text changes, so a page rendering its text layer re-searches
 * that page alone.
 */
function findMatches(content: Element, term: string, searchedRoots: WeakMap<Element, Range[]>) {
  const matches: TextMatch[] = []
  let truncated = false
  for (const root of content.querySelectorAll(DOCUMENT_TEXT.root)) {
    let ranges = searchedRoots.get(root)
    if (!ranges) {
      ranges = findTextRanges(root, term, DOCUMENT_TEXT, MATCH_LIMIT + 1)
      searchedRoots.set(root, ranges)
    }
    const remaining = MATCH_LIMIT - matches.length
    truncated = ranges.length > remaining
    ranges
      .slice(0, remaining)
      .forEach((range, occurrence) => matches.push({ root, occurrence, range }))
    if (truncated) break
  }
  return { matches, truncated }
}

/** Whether a change can move a match, as a drawn canvas or anything find skips cannot. */
function changesText(record: MutationRecord): boolean {
  if (record.type === 'characterData') return true
  return [...record.addedNodes, ...record.removedNodes].some(
    (node) => !(node instanceof Element && node.matches(DOCUMENT_TEXT.excluded))
  )
}

/**
 * The roots a change may have rewritten: the one it happened inside, or any it removed, whose text
 * could change while detached before it returns.
 */
function changedRoots(record: MutationRecord): Element[] {
  const { root } = DOCUMENT_TEXT
  const target = record.target instanceof Element ? record.target : record.target.parentElement
  const inside = target?.closest(root)
  if (inside) return [inside]
  return [...record.removedNodes].flatMap((node) =>
    node instanceof Element
      ? [...(node.matches(root) ? [node] : []), ...node.querySelectorAll(root)]
      : []
  )
}

/**
 * A range's box on screen. A browser without `currentCSSZoom` (Safari before 26.4) measures text
 * inside a CSS zoom, as a paged document's content is, in that zoom's own units.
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

/**
 * Find in a rendered document (a PDF's text layers, a Word document's pages): `enabled` claims
 * Cmd/Ctrl+F, `contentRef` holds the rendered pages, and `viewportRef` is the scroll viewport the
 * matches are revealed in (a press while it is hidden is not its own). Matches paint through the CSS
 * Custom Highlight API without touching the markup, and the active one scrolls to the middle of the
 * viewport. Text that renders while find is open, as a PDF page's text layer does when it scrolls
 * near, joins the results and keeps the active match where it was.
 */
export function useDocumentFind(
  enabled: boolean,
  contentRef: RefObject<HTMLElement | null>,
  viewportRef: RefObject<HTMLElement | null>
): FindController {
  const inputRef = useRef<HTMLInputElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQueryState] = useState('')
  const [term, setTerm] = useState('')
  const [tally, setTally] = useState<FindTally>(EMPTY_TALLY)
  const stepRef = useRef<((direction: 1 | -1) => void) | null>(null)

  useEffect(() => {
    const next = query.trim()
    if (next === term) return
    const timer = setTimeout(() => setTerm(next), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [query, term])

  const show = useCallback(() => {
    if (document.activeElement instanceof HTMLElement && !inputRef.current) {
      restoreFocusRef.current = document.activeElement
    }
    setIsOpen(true)
  }, [])
  useFindShortcut({ enabled, inputRef, surfaceRef: viewportRef, onOpen: show })
  const open = useCallback(() => {
    show()
    focusFindInput(inputRef)
  }, [show])

  const close = useCallback(() => {
    setIsOpen(false)
    setQueryState('')
    setTerm('')
    const target = restoreFocusRef.current
    restoreFocusRef.current = null
    if (target?.isConnected) target.focus({ preventScroll: true })
  }, [])
  // A panel that collapses turns its find off, and an open bar goes with it.
  useEffect(() => {
    if (!enabled && isOpen) close()
  }, [enabled, isOpen, close])
  const submit = useCallback(() => setTerm(query.trim()), [query])
  const next = useCallback(() => stepRef.current?.(1), [])
  const prev = useCallback(() => stepRef.current?.(-1), [])

  const searched = isOpen ? term : ''
  useEffect(() => {
    const content = contentRef.current
    const viewport = viewportRef.current
    if (!searched || !content || !viewport) {
      setTally(EMPTY_TALLY)
      return
    }
    let matches: TextMatch[] = []
    let truncated = false
    const searchedRoots = new WeakMap<Element, Range[]>()
    let index = 0
    let active: TextMatch | undefined
    /**
     * The text node the active match was found in. A live Range whose node is removed moves to the
     * still-connected parent, so the Range alone can't tell that its text was redrawn.
     */
    let activeNode: Node | null = null
    let revealed = false
    let frame = 0
    const supported = typeof Highlight !== 'undefined'
    const all = supported ? new Highlight() : null
    const current = supported ? new Highlight() : null
    if (all && current) {
      CSS.highlights.set(DOCUMENT_HIGHLIGHT, all)
      CSS.highlights.set(DOCUMENT_ACTIVE_HIGHLIGHT, current)
    }

    const reveal = (target: TextMatch) => {
      const rect = screenRect(target.range)
      if (!rect.height) {
        target.root.scrollIntoView({ block: 'center' })
        return
      }
      const bounds = viewport.getBoundingClientRect()
      viewport.scrollTop += rect.top - bounds.top - viewport.clientHeight / 2 + rect.height / 2
      if (rect.left < bounds.left || rect.right > bounds.right)
        viewport.scrollLeft += rect.left - bounds.left - viewport.clientWidth / 2 + rect.width / 2
    }
    const activate = (nextIndex: number) => {
      index = nextIndex
      const target = matches[index]
      current?.clear()
      setTally((previous) =>
        previous.count === matches.length &&
        previous.index === index &&
        previous.truncated === truncated
          ? previous
          : { count: matches.length, index, truncated }
      )
      if (!target) return
      active = target
      activeNode = target.range.startContainer
      current?.add(target.range)
      if (revealed) return
      reveal(target)
      revealed = true
    }
    stepRef.current = (direction) => {
      if (!matches.length) return
      revealed = false
      activate((index + direction + matches.length) % matches.length)
    }
    const search = () => {
      /** A match whose text was redrawn, as a page's stand-in text giving way to its text layer, lands again. */
      if (activeNode && !activeNode.isConnected) revealed = false
      ;({ matches, truncated } = findMatches(content, searched, searchedRoots))
      all?.clear()
      for (const match of matches) all?.add(match.range)
      const kept = matches.findIndex(
        (match) => match.root === active?.root && match.occurrence === active.occurrence
      )
      if (kept < 0) revealed = false
      activate(Math.max(0, kept))
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(search)
    }
    const observer = new MutationObserver((records) => {
      let changed = false
      for (const record of records) {
        if (!changesText(record)) continue
        changed = true
        for (const root of changedRoots(record)) searchedRoots.delete(root)
      }
      if (changed) schedule()
    })
    observer.observe(content, { childList: true, characterData: true, subtree: true })
    schedule()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      stepRef.current = null
      if (CSS.highlights?.get(DOCUMENT_HIGHLIGHT) === all) CSS.highlights.delete(DOCUMENT_HIGHLIGHT)
      if (CSS.highlights?.get(DOCUMENT_ACTIVE_HIGHLIGHT) === current)
        CSS.highlights.delete(DOCUMENT_ACTIVE_HIGHLIGHT)
    }
  }, [searched, contentRef, viewportRef])

  return {
    isOpen,
    query,
    count: tally.count,
    currentIndex: tally.index,
    truncated: tally.truncated,
    isStale: query.trim() !== term,
    inputRef,
    open,
    setQuery: setQueryState,
    submit,
    next,
    prev,
    close,
  }
}
