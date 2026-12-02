import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { CommentRange } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/anchors'

/** One passage to mark: an open thread, or the draft a new comment is being written for. */
export interface CommentHighlight extends CommentRange {
  threadId: string
}

interface CommentHighlightState {
  decorations: DecorationSet
  activeThreadId: string | null
}

interface CommentHighlightMeta {
  /** New passages to mark; omitted when only the active thread changes. */
  highlights?: readonly CommentHighlight[]
  activeThreadId: string | null
}

const commentHighlightsKey = new PluginKey<CommentHighlightState>('fileCommentHighlights')

/** The id carried by the draft's highlight, which belongs to no saved thread yet. */
export const DRAFT_COMMENT_ID = '__draft__'

const HIGHLIGHT_CLASS = 'file-comment-highlight'
const ACTIVE_CLASS = 'file-comment-highlight-active'

/** The marked passages in a decoration set, keyed by thread. */
function highlightsOf(decorations: DecorationSet): CommentHighlight[] {
  return decorations.find().map((decoration) => ({
    threadId: decoration.spec.threadId as string,
    from: decoration.from,
    to: decoration.to,
  }))
}

function buildDecorations(
  doc: ProseMirrorNode,
  highlights: readonly CommentHighlight[],
  activeThreadId: string | null
): DecorationSet {
  const size = doc.content.size
  const decorations = highlights
    .filter((highlight) => highlight.from < highlight.to && highlight.to <= size)
    .map((highlight) =>
      Decoration.inline(
        highlight.from,
        highlight.to,
        {
          class:
            highlight.threadId === activeThreadId
              ? `${HIGHLIGHT_CLASS} ${ACTIVE_CLASS}`
              : HIGHLIGHT_CLASS,
          'data-comment-thread': highlight.threadId,
        },
        { threadId: highlight.threadId }
      )
    )
  return DecorationSet.create(doc, decorations)
}

export interface CommentHighlightsStorage {
  /** Called with the thread under a click on its highlight; the host opens it in the panel. */
  onSelectThread: ((threadId: string) => void) | null
  /** Starts a comment on the selection (Mod-Alt-M); `null` where comments are not offered. */
  onStartComment: (() => void) | null
}

declare module '@tiptap/core' {
  interface Storage {
    fileCommentHighlights: CommentHighlightsStorage
  }
}

/**
 * Marks commented passages in the document. The host resolves each thread's anchor and hands the
 * ranges in with {@link setCommentHighlights}; between handoffs the marks follow every edit through
 * the transaction mapping, so typing near a passage never leaves its highlight behind. Purely a
 * view decoration: nothing here touches the document or its saved Markdown.
 */
export const CommentHighlights = Extension.create<Record<string, never>, CommentHighlightsStorage>({
  name: 'fileCommentHighlights',

  addStorage() {
    return { onSelectThread: null, onStartComment: null }
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Alt-m': () => {
        const start = this.storage.onStartComment
        if (!start || this.editor.state.selection.empty) return false
        start()
        return true
      },
    }
  },

  addProseMirrorPlugins() {
    const storage = this.storage
    return [
      new Plugin<CommentHighlightState>({
        key: commentHighlightsKey,
        state: {
          init: () => ({ decorations: DecorationSet.empty, activeThreadId: null }),
          apply(tr, previous) {
            const meta = tr.getMeta(commentHighlightsKey) as CommentHighlightMeta | undefined
            if (meta) {
              const highlights = meta.highlights ?? highlightsOf(previous.decorations)
              return {
                decorations: buildDecorations(tr.doc, highlights, meta.activeThreadId),
                activeThreadId: meta.activeThreadId,
              }
            }
            if (!tr.docChanged) return previous
            return { ...previous, decorations: previous.decorations.map(tr.mapping, tr.doc) }
          },
        },
        props: {
          decorations: (state) => commentHighlightsKey.getState(state)?.decorations,
          handleClick(view, pos) {
            const state = commentHighlightsKey.getState(view.state)
            const hit = state?.decorations
              .find(pos, pos)
              .find((decoration) => decoration.spec.threadId !== DRAFT_COMMENT_ID)
            const threadId = hit?.spec.threadId as string | undefined
            if (!threadId || !storage.onSelectThread) return false
            storage.onSelectThread(threadId)
            return false
          },
        },
      }),
    ]
  },
})

/** The passages currently marked, as their document ranges after any edits since the handoff. */
export function readCommentHighlightRanges(state: EditorState): Map<string, CommentRange> {
  const ranges = new Map<string, CommentRange>()
  for (const { threadId, from, to } of highlightsOf(
    commentHighlightsKey.getState(state)?.decorations ?? DecorationSet.empty
  )) {
    const current = ranges.get(threadId)
    ranges.set(threadId, {
      from: Math.min(current?.from ?? from, from),
      to: Math.max(current?.to ?? to, to),
    })
  }
  return ranges
}

/** Replaces the marked passages and which one is active. */
export function setCommentHighlights(
  view: EditorView,
  highlights: readonly CommentHighlight[],
  activeThreadId: string | null
): void {
  const meta: CommentHighlightMeta = { highlights, activeThreadId }
  view.dispatch(view.state.tr.setMeta(commentHighlightsKey, meta).setMeta('addToHistory', false))
}

/** Changes which thread's passage is shown as selected, keeping the passages as they are. */
export function setActiveCommentHighlight(view: EditorView, activeThreadId: string | null): void {
  const meta: CommentHighlightMeta = { activeThreadId }
  view.dispatch(view.state.tr.setMeta(commentHighlightsKey, meta).setMeta('addToHistory', false))
}
