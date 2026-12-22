'use client'

import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import {
  ACTIVE_MATCH_CLASS,
  getFindTally,
  replaceActiveFindMatch,
  replaceAllFindMatches,
  setFindQuery,
  stepFindMatch,
} from '@/components/file-viewer/rich-markdown-editor/find/find-extension'
import { focusFindInput, useFindShortcut } from '@/components/find-bar/use-find-shortcut'
import { toast } from '@/lib/toast/sink'

const ACTIVE_MATCH_SELECTOR = `[class~='${ACTIVE_MATCH_CLASS}']`

interface MarkdownFindController {
  isOpen: boolean
  query: string
  count: number
  currentIndex: number
  truncated: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  replacement: string
  setQuery: (query: string) => void
  setReplacement: (replacement: string) => void
  next: () => void
  prev: () => void
  replaceCurrent: () => void
  replaceAll: () => void
  /** Opens find from a button, or returns to it while it is open. */
  onOpen: () => void
  close: () => void
}

interface FindTally {
  count: number
  currentIndex: number
  truncated: boolean
}

const EMPTY_TALLY: FindTally = { count: 0, currentIndex: 0, truncated: false }

function warnReplacementLimit(): void {
  toast.warning('Replacement is too large', {
    description: 'Use the source editor for changes this large.',
  })
}

interface UseMarkdownFindOptions {
  editor: Editor | null
  /** Whether this editor claims Cmd/Ctrl+F. */
  enabled: boolean
  /** Holds the document: a press while it is hidden is not its own. */
  surfaceRef: React.RefObject<HTMLElement | null>
}

/**
 * Find and replace in the document. The match set lives in the editor plugin, which re-searches on
 * every change; this mirrors only the tally the bar shows, and reveals each match as it activates.
 */
export function useMarkdownFind({
  editor,
  enabled,
  surfaceRef,
}: UseMarkdownFindOptions): MarkdownFindController {
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQueryState] = useState('')
  const [replacement, setReplacement] = useState('')
  const [tally, setTally] = useState<FindTally>(EMPTY_TALLY)
  const inputRef = useRef<HTMLInputElement>(null)
  const editorRef = useRef(editor)
  editorRef.current = editor

  const revealActiveMatch = useCallback(() => {
    requestAnimationFrame(() => {
      const current = editorRef.current
      if (!current || current.isDestroyed) return
      current.view.dom.querySelector(ACTIVE_MATCH_SELECTOR)?.scrollIntoView({ block: 'center' })
    })
  }, [])

  const syncTally = useCallback(() => {
    const current = editorRef.current
    if (!current || current.isDestroyed) return
    const { matches, activeIndex, truncated } = getFindTally(current.state)
    setTally((previous) =>
      previous.count === matches.length &&
      previous.currentIndex === activeIndex &&
      previous.truncated === truncated
        ? previous
        : { count: matches.length, currentIndex: activeIndex, truncated }
    )
  }, [])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !isOpen) return
    syncTally()
    editor.on('transaction', syncTally)
    return () => {
      editor.off('transaction', syncTally)
    }
  }, [editor, isOpen, syncTally])

  const queryRef = useRef(query)
  queryRef.current = query
  useEffect(() => {
    if (!editor || editor.isDestroyed || queryRef.current.length === 0) return
    setFindQuery(editor, queryRef.current)
  }, [editor])

  const setQuery = useCallback(
    (next: string) => {
      setQueryState(next)
      const current = editorRef.current
      if (!current || current.isDestroyed) return
      setFindQuery(current, next)
      revealActiveMatch()
    },
    [revealActiveMatch]
  )

  const step = useCallback(
    (delta: number) => {
      const current = editorRef.current
      if (!current || current.isDestroyed) return
      stepFindMatch(current, delta)
      revealActiveMatch()
    },
    [revealActiveMatch]
  )
  const next = useCallback(() => step(1), [step])
  const prev = useCallback(() => step(-1), [step])

  const replaceCurrent = useCallback(() => {
    const current = editorRef.current
    if (
      !current ||
      current.isDestroyed ||
      !replaceActiveFindMatch(current, replacement, warnReplacementLimit)
    )
      return
    revealActiveMatch()
  }, [replacement, revealActiveMatch])

  const replaceAll = useCallback(() => {
    const current = editorRef.current
    if (!current || current.isDestroyed) return
    replaceAllFindMatches(current, replacement, warnReplacementLimit)
  }, [replacement])

  /** Closing ends the search: term, highlights and active match all go. */
  const close = useCallback(() => {
    setIsOpen(false)
    setQueryState('')
    setReplacement('')
    setTally(EMPTY_TALLY)
    const current = editorRef.current
    if (current && !current.isDestroyed) setFindQuery(current, '')
    requestAnimationFrame(() => {
      if (current && !current.isDestroyed) current.commands.focus()
    })
  }, [])

  const open = useCallback(() => setIsOpen(true), [])
  useFindShortcut({ enabled, inputRef, surfaceRef, onOpen: open })
  const onOpen = useCallback(() => {
    open()
    focusFindInput(inputRef)
  }, [open])

  return {
    isOpen,
    query,
    replacement,
    count: tally.count,
    currentIndex: tally.currentIndex,
    truncated: tally.truncated,
    inputRef,
    setQuery,
    setReplacement,
    next,
    prev,
    replaceCurrent,
    replaceAll,
    onOpen,
    close,
  }
}
