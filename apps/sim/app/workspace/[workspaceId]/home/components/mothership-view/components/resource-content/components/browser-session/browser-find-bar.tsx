'use client'

import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { BrowserFindResult } from '@sim/browser-protocol'
import {
  findInBrowserPage,
  onBrowserFindResult,
  stopBrowserFind,
} from '@/lib/browser-agent/transport'
import { matchesShortcut } from '@/lib/core/utils/keyboard'
import { hasPrimaryModifier, isMacPlatform } from '@/lib/core/utils/platform'
import { FindBar } from '@/app/workspace/[workspaceId]/components/find-bar'

interface BrowserFindBarProps {
  scopeId: string
  /**
   * Owned by the panel so Mod+F can re-focus and select an already-open bar,
   * the way pressing it twice in Chrome does.
   */
  inputRef: RefObject<HTMLInputElement | null>
  /** The query the bar last closed with; a reopened bar starts from it, as Chrome's does. */
  initialQuery: string
  /** Receives the query as the bar closes, so typing never re-renders the panel. */
  onQueryKept: (query: string) => void
  onClose: () => void
}

/**
 * Find-in-page for the embedded browser, driven by Chromium's own find — the
 * highlighting, active-match colouring, and wrap-around are the browser's, not
 * a re-implementation. Chromium streams provisional counts while it scans, so a
 * zero reads as loading until the update is final.
 *
 * Kept in the browser chrome beside the omnibox: a renderer element floating
 * over the native page would sit underneath its WebContentsView.
 */
export function BrowserFindBar({
  inputRef,
  initialQuery,
  onQueryKept,
  onClose,
  scopeId,
}: BrowserFindBarProps) {
  const [query, setQuery] = useState(initialQuery)
  const [result, setResult] = useState<BrowserFindResult | null>(null)
  const keptQueryRef = useRef(initialQuery)

  useEffect(() => onBrowserFindResult(setResult, scopeId), [scopeId])

  // A reopened bar holds its last query selected, as Chrome's does, so the first keystroke replaces it.
  useLayoutEffect(() => {
    inputRef.current?.select()
  }, [inputRef])

  // Stopping the find is the only thing that clears the highlights, so it has
  // to survive every unmount path — panel teardown and tab close included.
  // Focus-neutral: an unmount here is the panel going away, not a dismissal.
  useEffect(() => () => stopBrowserFind(false, scopeId), [scopeId])

  useEffect(() => {
    const kept = keptQueryRef
    return () => onQueryKept(kept.current)
  }, [onQueryKept])

  /**
   * Dismissal proper. Stops the find with focus handed back to the page before
   * unmounting, so the keystroke after Escape goes to the page the way it does
   * in Chrome. The unmount cleanup then no-ops — the find is already stopped.
   */
  const dismiss = useCallback(() => {
    stopBrowserFind(true, scopeId)
    onClose()
  }, [onClose, scopeId])

  /**
   * Typing begins a new Chromium find session and re-lights every match;
   * stepping continues that session so Chromium advances the active match
   * instead of rescanning the page from the top.
   */
  const runFind = useCallback(
    (nextQuery: string, step: 'none' | 'forward' | 'back') => {
      if (nextQuery === '') {
        setResult(null)
        stopBrowserFind(false, scopeId)
        return
      }
      findInBrowserPage(
        {
          query: nextQuery,
          newSession: step === 'none',
          forward: step !== 'back',
        },
        scopeId
      )
    },
    [scopeId]
  )

  // A bar reopened with the last query lights its matches again, as Chrome's does.
  useEffect(() => {
    if (initialQuery !== '') runFind(initialQuery, 'none')
  }, [initialQuery, runFind])

  const step = useCallback(
    (direction: 'forward' | 'back') => {
      if (query === '') return
      runFind(query, direction)
      // Clicking an arrow must not strand focus on the button — the next thing
      // typed still belongs in the query.
      inputRef.current?.focus()
    },
    [query, runFind, inputRef]
  )

  /**
   * Mod+G and (off macOS) F3 step like Enter, each with Shift for the previous match, as in
   * Chrome. Enter and Escape are the shared find bar's own.
   */
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation()
    // Keys during an IME composition edit the composed text.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const stepsFind =
      (event.key === 'F3' &&
        !isMacPlatform() &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey) ||
      (hasPrimaryModifier(event) &&
        (matchesShortcut(event, 'g') || matchesShortcut(event, 'g', { shift: true })))
    if (!stepsFind) return
    event.preventDefault()
    step(event.shiftKey ? 'back' : 'forward')
  }

  return (
    // The panel and the global command layer both listen for keys typed here.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- catches keys as they bubble from the find input inside it
    <div className='min-w-0' onKeyDown={handleKeyDown}>
      <FindBar
        docked
        autoFocus
        ariaLabel='Find in page'
        inputRef={inputRef}
        query={query}
        onQueryChange={(nextQuery) => {
          setQuery(nextQuery)
          keptQueryRef.current = nextQuery
          runFind(nextQuery, 'none')
        }}
        onNext={() => step('forward')}
        onPrev={() => step('back')}
        onClose={dismiss}
        count={result?.matches ?? 0}
        currentIndex={(result?.activeMatchOrdinal ?? 1) - 1}
        truncated={false}
        isLoading={!result?.final}
      />
    </div>
  )
}
