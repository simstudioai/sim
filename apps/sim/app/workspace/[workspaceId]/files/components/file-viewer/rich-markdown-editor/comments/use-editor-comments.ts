import { useCallback, useEffect } from 'react'
import { toast } from '@sim/emcn'
import type { Editor } from '@tiptap/react'
import { useFileCommentActions } from '@/app/workspace/[workspaceId]/files/components/file-comments'
import {
  type CommentRange,
  captureCommentAnchor,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/anchors'
import { readCommentHighlightRanges } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/highlights'

/**
 * Connects an editor to the open file's comment actions, when the surface offers comments: a click
 * on a highlight opens its thread, the panel can scroll a thread's passage into view, and Mod-Alt-M
 * starts a comment. Reads only the stable actions, so new comments never re-render the editor; the
 * highlights themselves follow the threads in `CommentHighlightSync`. Returns the handler that
 * starts a comment on `range` (the editor's selection when omitted), or `undefined` where comments
 * are not offered.
 */
interface UseEditorCommentsProps {
  editor: Editor | null
}

export function useEditorComments({
  editor,
}: UseEditorCommentsProps): ((range?: CommentRange) => void) | undefined {
  const actions = useFileCommentActions()
  const selectThread = actions?.selectThread
  const registerScrollHandler = actions?.registerScrollHandler
  const startDraft = actions?.startDraft

  useEffect(() => {
    if (!editor || !selectThread) return
    editor.storage.fileCommentHighlights.onSelectThread = selectThread
    return () => {
      editor.storage.fileCommentHighlights.onSelectThread = null
    }
  }, [editor, selectThread])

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
