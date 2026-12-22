'use client'

import { type RefObject, useCallback, useEffect, useState } from 'react'
import type { BrowserFindResult } from '@sim/browser-protocol'
import {
  findInBrowserPage,
  onBrowserFindResult,
  stopBrowserFind,
} from '@/lib/browser-agent/transport'
import { FindBar } from '@/app/workspace/[workspaceId]/components/find-bar'

interface BrowserFindBarProps {
  scopeId: string
  /**
   * Owned by the panel so Mod+F can re-focus and select an already-open bar,
   * the way pressing it twice in Chrome does.
   */
  inputRef: RefObject<HTMLInputElement | null>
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
export function BrowserFindBar({ inputRef, onClose, scopeId }: BrowserFindBarProps) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<BrowserFindResult | null>(null)

  useEffect(() => onBrowserFindResult(setResult, scopeId), [scopeId])

  // Stopping the find is the only thing that clears the highlights, so it has
  // to survive every unmount path — panel teardown and tab close included.
  // Focus-neutral: an unmount here is the panel going away, not a dismissal.
  useEffect(() => () => stopBrowserFind(false, scopeId), [scopeId])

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

  return (
    // The panel and the global command layer both listen for keys typed here.
    <div className='min-w-0' onKeyDown={(event) => event.stopPropagation()}>
      <FindBar
        docked
        autoFocus
        ariaLabel='Find in page'
        inputRef={inputRef}
        query={query}
        onQueryChange={(nextQuery) => {
          setQuery(nextQuery)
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
