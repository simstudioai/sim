import { useCallback, useEffect, useRef } from 'react'
import { toast } from '@sim/emcn'
import type { Editor } from '@tiptap/react'
import { useFileCommentsContext } from '@/app/workspace/[workspaceId]/files/components/file-comments'
import {
  type CommentRange,
  captureCommentAnchor,
  flattenDocument,
  resolveCommentAnchor,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/anchors'
import {
  type CommentHighlight,
  DRAFT_COMMENT_ID,
  readCommentHighlightRanges,
  setActiveCommentHighlight,
  setCommentHighlights,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/highlights'

/** Re-anchoring waits for typing to pause; between passes the highlights follow edits on their own. */
const REANCHOR_DELAY_MS = 300

/**
 * Connects an editor to the open file's comments, when the surface offers them: marks each open
 * thread's passage and the draft's, tells the panel the document order of the threads, scrolls to
 * a thread the panel asks for, and opens a thread when its highlight is clicked. Returns the
 * handler that starts a comment on `range` (the editor's selection when omitted), or `undefined`
 * where comments are not offered.
 */
export function useEditorComments(
  editor: Editor | null
): ((range?: CommentRange) => void) | undefined {
  const comments = useFileCommentsContext()
  const threads = comments?.threads
  const draft = comments?.draft ?? null
  const selectThread = comments?.selectThread
  const reportLayout = comments?.reportLayout
  const registerScrollHandler = comments?.registerScrollHandler
  const startDraft = comments?.startDraft
  const highlightedThreadId = draft ? DRAFT_COMMENT_ID : (comments?.activeThreadId ?? null)
  /** The highlighted thread as last applied, so a full re-anchor keeps it highlighted. */
  const highlightedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!editor || !selectThread) return
    editor.storage.fileCommentHighlights.onSelectThread = selectThread
    return () => {
      editor.storage.fileCommentHighlights.onSelectThread = null
    }
  }, [editor, selectThread])

  useEffect(() => {
    if (!editor || !threads || !reportLayout) return
    let timer: ReturnType<typeof setTimeout> | null = null

    const anchorAll = () => {
      if (editor.isDestroyed) return
      const flat = flattenDocument(editor.state.doc)
      const highlights: CommentHighlight[] = []
      const placed: { threadId: string; from: number }[] = []
      const detached: string[] = []
      for (const thread of threads) {
        const range = resolveCommentAnchor(flat, thread.anchor)
        if (!range) {
          detached.push(thread.id)
          continue
        }
        placed.push({ threadId: thread.id, from: range.from })
        if (!thread.resolvedAt) highlights.push({ threadId: thread.id, ...range })
      }
      const draftRange = draft ? resolveCommentAnchor(flat, draft) : null
      if (draftRange) highlights.push({ threadId: DRAFT_COMMENT_ID, ...draftRange })
      setCommentHighlights(editor.view, highlights, highlightedRef.current)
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
  }, [editor, threads, draft, reportLayout])

  useEffect(() => {
    highlightedRef.current = highlightedThreadId
    if (!editor || editor.isDestroyed) return
    setActiveCommentHighlight(editor.view, highlightedThreadId)
  }, [editor, highlightedThreadId])

  useEffect(() => {
    if (!editor || !registerScrollHandler) return
    return registerScrollHandler((threadId) => {
      if (editor.isDestroyed || !editor.isInitialized) return
      const range = readCommentHighlightRanges(editor.state).get(threadId)
      if (!range) return
      const { node } = editor.view.domAtPos(range.from)
      const target = node instanceof HTMLElement ? node : node.parentElement
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [editor, registerScrollHandler])

  const startComment = useCallback(
    (range?: CommentRange) => {
      if (!editor || !startDraft) return
      const { from, to } = range ?? editor.state.selection
      const captured = captureCommentAnchor(editor.state.doc, from, to)
      if (captured.status === 'too_long') {
        toast.error('Select less text to comment on')
        return
      }
      if (captured.status === 'ok') startDraft(captured.anchor)
    },
    [editor, startDraft]
  )

  useEffect(() => {
    if (!editor || !startDraft) return
    editor.storage.fileCommentHighlights.onStartComment = () => startComment()
    return () => {
      editor.storage.fileCommentHighlights.onStartComment = null
    }
  }, [editor, startDraft, startComment])

  return startDraft ? startComment : undefined
}
