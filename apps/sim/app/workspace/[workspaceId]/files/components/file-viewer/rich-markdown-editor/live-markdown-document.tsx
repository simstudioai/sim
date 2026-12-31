'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { cn, toast } from '@sim/emcn'
import type { FileDocOwner } from '@sim/realtime-protocol/file-doc-target'
import { formatPasteLimit } from '@sim/utils/paste'
import type { JSONContent } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import type { EditorProps, EditorView } from '@tiptap/pm/view'
import { type Editor, EditorContent, useEditor } from '@tiptap/react'
import { CollaborationNotice } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/collaboration-notice'
import {
  awaitsSharedContent,
  type CollaborationStatus,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/readiness'
import {
  useCollaborationLifecycle,
  useCollaborativeEditable,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/use-collaboration-lifecycle'
import { useFileDocCollaboration } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/use-file-doc-collaboration'
import {
  createDocumentSizeLimit,
  type DocumentSizeProblem,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/document-size-limit'
import { createMarkdownEditorExtensions } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/editor-extensions'
import { scrollToHeading } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/heading-anchors'
import {
  normalizeLinkHref,
  postProcessSerializedMarkdown,
  splitFrontmatter,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/markdown-fidelity'
import {
  parseMarkdownToDoc,
  serializeDocToMarkdown,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/markdown-parse'
import { EditorBubbleMenu } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/menus/bubble-menu'
import { LinkHoverCard } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/menus/link-hover-card'
import { TableBubbleMenu } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/menus/table-menu'
import { isRoundTripSafe } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/round-trip-safety'
import { type FileContentSource, FileContentSourceProvider } from '@/hooks/use-file-content-source'
import '@sim/emcn/components/code/code.css'
import '@/app/workspace/[workspaceId]/files/components/file-viewer/document-table.css'
import '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/rich-markdown-editor.css'

/** Its menus float over the page: the document is one part of it, with no pane of its own. */
const BODY_PORTAL: React.RefObject<HTMLDivElement | null> = { current: null }

/** There are no files here to show, and fetching from wherever the text says would tell them so. */
const NO_IMAGES: FileContentSource = { buildUrl: () => '', resolveImageSrc: () => undefined }

const SIZE_PROBLEMS: Record<NonNullable<DocumentSizeProblem>, string> = {
  full: 'This has reached its length limit. Delete some text to add more.',
  unsavable: 'This is too long to save. Delete some text to save your changes.',
}

const PROSE_CLASS = 'rich-markdown-nodes rich-markdown-prose rich-markdown-page-prose'
const SURFACE_CLASS =
  'flex flex-1 flex-col selection:bg-[var(--selection-bg)] selection:text-[var(--text-primary)] dark:selection:bg-[var(--selection-dark)] dark:selection:text-white'

/** Takes out what only a workspace can offer. */
function leaveWorkspace(editor: Editor): void {
  editor.storage.mentionMenu.enabled = false
  editor.storage.slashCommand.withoutCharts = true
}

const linkAt = ({ target }: Event) =>
  target instanceof Element ? target.closest('a')?.getAttribute('href') : undefined

/**
 * Follows a clicked link as the Files editor does: at once where nothing can be written, and with a
 * modifier where a click places the cursor. One the host opens in its own place needs no modifier.
 */
function linkEvents(
  onOpenLink: React.RefObject<LiveMarkdownDocumentProps['onOpenLink']>
): EditorProps {
  const follows = (view: EditorView, event: MouseEvent) =>
    !view.editable || event.metaKey || event.ctrlKey
  return {
    handleClick: (view, _pos, event) => Boolean(linkAt(event)) && follows(view, event),
    handleDOMEvents: {
      click(view, event) {
        const href = linkAt(event)
        if (!href) return false
        if (!onOpenLink.current?.(href)) {
          if (!follows(view, event)) return false
          const url = normalizeLinkHref(href)
          if (url.startsWith('#')) scrollToHeading(view, url)
          else if (url) window.open(url, '_blank', 'noopener,noreferrer')
        }
        event.preventDefault()
        return true
      },
    },
  }
}

interface LiveMarkdownDocumentProps {
  owner: FileDocOwner
  documentId: string
  user: { id: string; name: string }
  /** The document as last saved, shown until the live one arrives. Read once. */
  savedMarkdown: string
  label: string
  placeholder: string
  maxSize: number
  maxBytes: number
  /** Opens a link the host has a place of its own for, returning whether it did. */
  onOpenLink?: (href: string) => boolean
  /** Writing is no longer allowed; the document opens again as it is now. */
  onWriteAccessLost?: () => void
  /** The person first wrote in the document here, before it is saved. */
  onEdit?: () => void
  /** The document as it is left behind, if anything was written in it here. */
  onLeave?: (doc: JSONContent, toMarkdown: (doc: JSONContent) => string) => void
  /** The saved document as plain reading, for Markdown the editor would not give back unchanged. */
  readOnlyView: ReactNode
}

/**
 * A live, shared Markdown document that is not a file: the Files editor's own extensions, shared
 * history and recovery, without its files, mentions or chat. The relay saves it, so it never saves
 * anything itself.
 */
export function LiveMarkdownDocument(props: LiveMarkdownDocumentProps) {
  const [isEditable] = useState(() => isRoundTripSafe(props.savedMarkdown))
  const [generation, setGeneration] = useState(0)
  if (!isEditable)
    return (
      <>
        <p role='status' className='mb-4 text-small text-[var(--text-muted)]'>
          This can't be edited here because of its length or formatting.
        </p>
        {props.readOnlyView}
      </>
    )
  return (
    <FileContentSourceProvider value={NO_IMAGES}>
      <LiveSurface
        key={generation}
        {...props}
        onWriteAccessLost={() => {
          setGeneration((current) => current + 1)
          props.onWriteAccessLost?.()
        }}
      />
    </FileContentSourceProvider>
  )
}

function LiveSurface({
  owner,
  documentId,
  user,
  savedMarkdown,
  label,
  placeholder,
  maxSize,
  maxBytes,
  onOpenLink,
  onWriteAccessLost,
  onEdit,
  onLeave,
}: LiveMarkdownDocumentProps) {
  const [status, setStatus] = useState<CollaborationStatus>('connecting')
  const [sizeProblem, setSizeProblem] = useState<DocumentSizeProblem>(null)
  const collaboration = useFileDocCollaboration({
    owner,
    fileId: documentId,
    userId: user.id,
    userName: user.name,
    enabled: true,
    onWriteAccessLost,
  })
  const [hasBeenReady, setHasBeenReady] = useState(false)
  if (status === 'ready' && !hasBeenReady) setHasBeenReady(true)
  /**
   * Once this document has been in step with the shared one, a lost connection does not stop the
   * writing: the provider journals what it cannot send and sends it on rejoining. Without a provider
   * nothing would hear the edits. Losing access still stops it.
   */
  const keepsChanges = status === 'reconnecting' && hasBeenReady
  const isEditable =
    (status === 'ready' || keepsChanges) &&
    collaboration?.provider != null &&
    collaboration.canWrite

  const editorRef = useRef<Editor | null>(null)
  const isEditedRef = useRef(false)
  const onEditRef = useRef(onEdit)
  onEditRef.current = onEdit
  const onLeaveRef = useRef(onLeave)
  onLeaveRef.current = onLeave
  const onOpenLinkRef = useRef(onOpenLink)
  onOpenLinkRef.current = onOpenLink

  const [extensions] = useState(() => [
    ...createMarkdownEditorExtensions({
      placeholder,
      collaboration: collaboration ?? undefined,
      // One person owns the document, so any other cursor in it is their own in another window.
      carets: false,
      pasteAdmission: {
        maxResultBytes: maxBytes,
        maxResultCharacters: maxSize,
        getCurrentText: () => editorRef.current?.getMarkdown() ?? '',
        onRejected: (reason) =>
          toast.warning(
            reason === 'formatting' ? 'Pasted without automatic formatting' : 'Paste is too large',
            { description: `Keep this under ${formatPasteLimit(maxBytes)}.` }
          ),
      },
    }),
    createDocumentSizeLimit({ maxSize, maxBytes, onProblemChange: setSizeProblem }),
  ])

  const editor = useEditor({
    extensions,
    editable: isEditable,
    enablePasteRules: false,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    content: '',
    onCreate: ({ editor }) => leaveWorkspace(editor),
    editorProps: {
      attributes: {
        class: PROSE_CLASS,
        'aria-label': label,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-readonly': String(!isEditable),
        'data-owned-shortcuts': 'Mod+K',
        'data-paste-max-bytes': String(maxBytes),
        'data-paste-max-html-bytes': String(maxBytes),
        'data-paste-handles-images': 'false',
      },
      ...linkEvents(onOpenLinkRef),
      /** A file dropped here has nowhere to go, and the browser would leave the page to open it. */
      handleDrop(_view, event) {
        if (!event.dataTransfer?.files.length) return false
        event.preventDefault()
        return true
      },
    },
    onUpdate({ editor, transaction }) {
      if (isEditedRef.current) return
      if (editor.isEditable && transaction.docChanged && !isChangeOrigin(transaction)) {
        isEditedRef.current = true
        onEditRef.current?.()
      }
    },
  })

  useEffect(() => {
    editorRef.current = editor
    return () => {
      if (!editor || editor.isDestroyed || !isEditedRef.current) return
      isEditedRef.current = false
      onLeaveRef.current?.(editor.getJSON(), (doc) =>
        postProcessSerializedMarkdown(serializeDocToMarkdown(doc)).trimEnd()
      )
    }
  }, [editor])

  useCollaborationLifecycle({ collaboration, editor, setStatus, canEdit: true })
  useCollaborativeEditable(editor, true, isEditable)

  const showsSavedCopy = awaitsSharedContent(status, collaboration?.doc)
  return (
    <div className={cn('relative flex flex-1 flex-col', isEditable && 'cursor-text')}>
      <div className='sticky top-0 z-10 bg-[var(--bg)]'>
        <CollaborationNotice
          status={status}
          failure={collaboration?.provider?.joinError ?? null}
          keepsChanges={keepsChanges && isEditable}
          className='border-b-0 px-0'
        />
        {sizeProblem && (
          <p role='status' className='py-2 text-small text-[var(--text-muted)]'>
            {SIZE_PROBLEMS[sizeProblem]}
          </p>
        )}
      </div>
      {editor && <EditorBubbleMenu editor={editor} scrollContainerRef={BODY_PORTAL} />}
      {editor && <TableBubbleMenu editor={editor} scrollContainerRef={BODY_PORTAL} />}
      {editor && <LinkHoverCard editor={editor} onOpenLink={onOpenLink} />}
      {showsSavedCopy && (
        <SavedCopy
          markdown={savedMarkdown}
          label={label}
          placeholder={placeholder}
          onOpenLink={onOpenLink}
        />
      )}
      <EditorContent editor={editor} className={cn(SURFACE_CLASS, showsSavedCopy && 'hidden')} />
    </div>
  )
}

type SavedCopyProps = Pick<LiveMarkdownDocumentProps, 'label' | 'placeholder' | 'onOpenLink'> & {
  markdown: string
}

/** The saved document in an editor that shares nothing and takes no edits, so the swap is unseen. */
function SavedCopy({ markdown, label, placeholder, onOpenLink }: SavedCopyProps) {
  const [extensions] = useState(() => createMarkdownEditorExtensions({ placeholder }))
  const [content] = useState(() => parseMarkdownToDoc(splitFrontmatter(markdown).body))
  const onOpenLinkRef = useRef(onOpenLink)
  onOpenLinkRef.current = onOpenLink
  const editor = useEditor({
    extensions,
    editable: false,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    content,
    editorProps: {
      attributes: {
        class: PROSE_CLASS,
        'aria-label': label,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-readonly': 'true',
      },
      ...linkEvents(onOpenLinkRef),
    },
  })
  return <EditorContent editor={editor} className={SURFACE_CLASS} />
}
