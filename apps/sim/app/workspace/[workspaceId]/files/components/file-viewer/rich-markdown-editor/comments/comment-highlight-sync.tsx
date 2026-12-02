'use client'

import { useEffect, useRef } from 'react'
import type { Editor } from '@tiptap/react'
import {
  useFileCommentActions,
  useFileCommentsState,
} from '@/app/workspace/[workspaceId]/files/components/file-comments'
import {
  type CommentRange,
  flattenDocument,
  resolveCommentAnchor,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/anchors'
import {
  type CommentHighlight,
  DRAFT_COMMENT_ID,
  readCommentHighlightRanges,
  setCommentHighlights,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/highlights'

/** Re-anchoring waits for typing to pause; between passes the highlights follow edits on their own. */
const REANCHOR_DELAY_MS = 300

/** The nearest ancestor that scrolls vertically, or the document's scroller. */
function scrollParentOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return document.documentElement
}

/**
 * Scrolls a thread's passage into the middle of the editor's scroll box when any of it is clipped.
 * An open thread's passage is read from its highlight, which follows edits; a resolved one has no
 * highlight, so it comes from the last anchoring pass. `smooth` follows a person's own selection;
 * a selection that arrives with the page (a link opened on a thread) jumps straight there.
 * Returns `false` when the passage has not been found yet.
 */
function revealPassage(
  editor: Editor,
  threadId: string,
  anchored: ReadonlyMap<string, CommentRange> | null,
  smooth: boolean
): boolean {
  if (editor.isDestroyed || !editor.isInitialized) return false
  const range = readCommentHighlightRanges(editor.state).get(threadId) ?? anchored?.get(threadId)
  if (!range) return false
  const { node } = editor.view.domAtPos(range.from)
  const target = node instanceof HTMLElement ? node : node.parentElement
  if (!target) return false
  const box = scrollParentOf(target).getBoundingClientRect()
  const rect = target.getBoundingClientRect()
  if (rect.top < box.top || rect.bottom > box.bottom) {
    target.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' })
  }
  return true
}

interface CommentHighlightSyncProps {
  editor: Editor
  /**
   * Whether the editor holds the file's real content. A collaborative document starts empty and
   * fills once it syncs; anchoring before then would report every thread as detached.
   */
  contentReady: boolean
}

/**
 * Keeps the editor's comment highlights in step with the threads: marks each open thread's passage
 * and the draft's, shows the selected one and brings it into view (also when a link opens the file
 * on a thread), and tells the panel the document order of the threads.
 * A child of the editor that renders nothing, so a thread refetch re-renders only this component.
 */
export function CommentHighlightSync({ editor, contentReady }: CommentHighlightSyncProps) {
  const state = useFileCommentsState()
  const reportLayout = useFileCommentActions()?.reportLayout
  const threads = state?.threads
  const draft = state?.draft ?? null
  const highlightedThreadId = draft ? DRAFT_COMMENT_ID : (state?.activeThreadId ?? null)
  /** The highlighted thread as last applied, so a full re-anchor keeps it highlighted. */
  const highlightedRef = useRef<string | null>(null)
  /** The selected thread still to be brought into view once its passage is marked. */
  const pendingRevealRef = useRef<string | null>(null)
  /** Every thread's passage, resolved ones included, as of the last anchoring pass. */
  const anchoredRef = useRef<Map<string, CommentRange> | null>(null)

  useEffect(() => {
    if (!threads || !reportLayout || !contentReady) return
    let timer: ReturnType<typeof setTimeout> | null = null

    const anchorAll = () => {
      if (editor.isDestroyed) return
      const flat = flattenDocument(editor.state.doc)
      const highlights: CommentHighlight[] = []
      const placed: { threadId: string; from: number }[] = []
      const anchored = new Map<string, CommentRange>()
      const detached: string[] = []
      for (const thread of threads) {
        const range = resolveCommentAnchor(flat, thread.anchor)
        if (!range) {
          detached.push(thread.id)
          continue
        }
        placed.push({ threadId: thread.id, from: range.from })
        anchored.set(thread.id, range)
        if (!thread.resolvedAt) highlights.push({ threadId: thread.id, ...range })
      }
      const draftRange = draft ? resolveCommentAnchor(flat, draft) : null
      if (draftRange) highlights.push({ threadId: DRAFT_COMMENT_ID, ...draftRange })
      setCommentHighlights(editor.view, highlightedRef.current, highlights)
      anchoredRef.current = anchored
      if (
        pendingRevealRef.current &&
        revealPassage(editor, pendingRevealRef.current, anchored, false)
      ) {
        pendingRevealRef.current = null
      }
      reportLayout({
        attached: placed.sort((a, b) => a.from - b.from).map((entry) => entry.threadId),
        detached,
      })
    }

    const scheduleAnchor = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(anchorAll, REANCHOR_DELAY_MS)
    }

    anchorAll()
    editor.on('transaction', scheduleAnchor)
    return () => {
      if (timer) clearTimeout(timer)
      editor.off('transaction', scheduleAnchor)
    }
  }, [editor, threads, draft, reportLayout, contentReady])

  useEffect(() => {
    highlightedRef.current = highlightedThreadId
    if (editor.isDestroyed) return
    setCommentHighlights(editor.view, highlightedThreadId)
    const selected = highlightedThreadId === DRAFT_COMMENT_ID ? null : highlightedThreadId
    pendingRevealRef.current =
      selected && !revealPassage(editor, selected, anchoredRef.current, true) ? selected : null
  }, [editor, highlightedThreadId])

  return null
}
