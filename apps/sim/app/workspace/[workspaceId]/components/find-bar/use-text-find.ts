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

/** A rendered document's text: find searches each root apart, so a match never spans two. */
export interface DocumentFindText extends FindTextShape {
  root: string
  /** The CSS highlight its matches paint under; the active one adds `-active`. */
  highlight: string
}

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
function findMatches(
  content: Element,
  text: DocumentFindText,
  term: string,
  searchedRoots: WeakMap<Element, Range[]>
) {
  const matches: TextMatch[] = []
  let truncated = false
  for (const root of content.querySelectorAll(text.root)) {
    let ranges = searchedRoots.get(root)
    if (!ranges) {
      ranges = findTextRanges(root, term, text, MATCH_LIMIT + 1)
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
function changesText(record: MutationRecord, text: DocumentFindText): boolean {
  if (record.type === 'characterData') return true
  return [...record.addedNodes, ...record.removedNodes].some(
    (node) => !(node instanceof Element && node.matches(text.excluded))
  )
}

/**
 * The roots a change may have rewritten: the one it happened inside, or any it removed, whose text
 * could change while detached before it returns.
 */
function changedRoots(record: MutationRecord, text: DocumentFindText): Element[] {
  const target = record.target instanceof Element ? record.target : record.target.parentElement
  const inside = target?.closest(text.root)
  if (inside) return [inside]
  return [...record.removedNodes].flatMap((node) =>
    node instanceof Element
      ? [...(node.matches(text.root) ? [node] : []), ...node.querySelectorAll(text.root)]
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

interface UseTextFindOptions {
  /** One constant per kind of document. */
  text: DocumentFindText
  /** Whether this document claims Cmd/Ctrl+F. */
  enabled: boolean
  /** Holds the rendered document find reads. */
  contentRef: RefObject<HTMLElement | null>
  /** The document's scroll viewport: matches are revealed in it, and a press while it is hidden is not its own. */
  viewportRef: RefObject<HTMLElement | null>
}

/**
 * Find in a rendered document (a PDF's text layers, a Word document's pages). Matches paint through
 * the CSS Custom Highlight API without touching the markup, and the active one scrolls to the middle
 * of the viewport. Text that renders while find is open, as a PDF page's text layer does when it
 * scrolls near, joins the results and keeps the active match where it was.
 */
export function useTextFind({
  text,
  enabled,
  contentRef,
  viewportRef,
}: UseTextFindOptions): FindController {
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
    let revealed = false
    let frame = 0
    const supported = typeof Highlight !== 'undefined'
    const all = supported ? new Highlight() : null
    const current = supported ? new Highlight() : null
    const activeName = `${text.highlight}-active`
    if (all && current) {
      CSS.highlights.set(text.highlight, all)
      CSS.highlights.set(activeName, current)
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
      if (active && !active.range.startContainer.isConnected) revealed = false
      ;({ matches, truncated } = findMatches(content, text, searched, searchedRoots))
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
        if (!changesText(record, text)) continue
        changed = true
        for (const root of changedRoots(record, text)) searchedRoots.delete(root)
      }
      if (changed) schedule()
    })
    observer.observe(content, { childList: true, characterData: true, subtree: true })
    schedule()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      stepRef.current = null
      if (CSS.highlights?.get(text.highlight) === all) CSS.highlights.delete(text.highlight)
      if (CSS.highlights?.get(activeName) === current) CSS.highlights.delete(activeName)
    }
  }, [text, searched, contentRef, viewportRef])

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
