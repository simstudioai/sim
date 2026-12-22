'use client'

import {
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { getFiletypeFromFileName, type SupportedLanguages } from '@pierre/diffs'
import { ContextMenu, type MenuAction } from '@sim/emcn/menu'
import { formatPasteLimit, PASTE_LIMITS } from '@sim/utils/paste'
import dynamic from 'next/dynamic'
import { CodeEditor, type CodeEditorHandle } from '@/components/file-viewer/code-editor/code-editor'
import { FileControls } from '@/components/file-viewer/file-controls'
import { FindButton } from '@/components/file-viewer/file-find'
import { PreviewError } from '@/components/file-viewer/preview-shared'
import { resolvePreviewType } from '@/components/file-viewer/preview-type'
import styles from '@/components/file-viewer/text-editor.module.css'
import { assessTextEditorPaste } from '@/components/file-viewer/text-editor-paste'
import type { FileEditingProps, PreviewMode } from '@/components/file-viewer/types'
import { useEditableFileContent } from '@/components/file-viewer/use-editable-file-content'
import { useSelectionCopyBridge } from '@/components/file-viewer/use-selection-copy-bridge'
import { useFindShortcut } from '@/components/find-bar/use-find-shortcut'
import { readSeparatorKey } from '@/lib/core/utils/separator-keys'
import {
  buildFileSelectionLabel,
  truncateSelectionText,
} from '@/lib/mothership/chat/selection-context'
import { toast } from '@/lib/toast/sink'
import type { FileDownloadSource } from '@/lib/uploads/client/download'
import { isSimPageSource } from '@/lib/workspace-files/page-compile'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import { useFileViewerStore } from '@/stores/file-viewer/store'
import type { ChatContext } from '@/stores/panel'

const PreviewPanel = dynamic(
  () => import('@/components/file-viewer/preview-panel').then((module) => module.PreviewPanel),
  { ssr: false }
)

const SPLIT_MIN_PCT = 20
const SPLIT_MAX_PCT = 80
const SPLIT_DEFAULT_PCT = 50
const SPLIT_KEYBOARD_STEP_PCT = 5

/** Syntax for a file whose name does not give it away, by MIME type. */
const LANGUAGE_BY_MIME: Partial<Record<string, SupportedLanguages>> = {
  'text/javascript': 'javascript',
  'application/javascript': 'javascript',
  'text/typescript': 'typescript',
  'application/typescript': 'typescript',
  'text/x-python': 'python',
  'application/json': 'json',
  'text/x-shellscript': 'bash',
  'text/x-sh': 'bash',
  'text/css': 'css',
  'text/html': 'html',
  'text/xml': 'xml',
  'application/xml': 'xml',
  'image/svg+xml': 'xml',
  'text/x-sql': 'sql',
  'application/x-yaml': 'yaml',
  'text/markdown': 'markdown',
  'text/x-mermaid': 'markdown',
}

function languageOf(file: { type: string; name: string }): SupportedLanguages {
  const named = getFiletypeFromFileName(file.name)
  return named === 'text' ? (LANGUAGE_BY_MIME[file.type] ?? named) : named
}

function isSaveShortcut(event: ReactKeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's'
}

interface TextEditorProps extends FileEditingProps {
  previewMode: PreviewMode
  /** Whether the open source claims Cmd/Ctrl+F. */
  enableFind: boolean
  /** Receives why a save was refused. */
  onSaveError?: (error: unknown) => void
}

/**
 * Text and code in the code editor, with the rendered preview beside it
 * (split, with a draggable and keyboard-resizable divider) or instead of it. Autosaves, recovers
 * an unsaved draft, and pauses on a conflicting save.
 */
export function TextEditor({
  file,
  workspaceId,
  canEdit,
  previewMode,
  enableFind,
  autoFocus,
  onDirtyChange,
  onSaveStatusChange,
  onSaveConflictChange,
  onSaveError,
  saveRef,
  downloadSourceRef,
  discardRef,
  onAddToChat,
  streamingContent,
  isAgentEditing,
  disableStreamingAutoScroll = false,
  previewContextKey,
}: TextEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const sourceRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<CodeEditorHandle>(null)
  const contentRef = useRef('')
  const sourcePaneId = useId()
  const [splitPct, setSplitPct] = useState(SPLIT_DEFAULT_PCT)
  const [resizing, setResizing] = useState(false)

  const {
    content,
    setDraftContent,
    isStreamInteractionLocked,
    isContentLoading,
    hasContentError,
    contentError,
    saveImmediately,
  } = useEditableFileContent({
    file,
    workspaceId,
    canEdit,
    streamingContent,
    isAgentEditing,
    onDirtyChange,
    onSaveStatusChange,
    onSaveConflictChange,
    onSaveError,
    saveRef,
    discardRef,
  })

  useLayoutEffect(() => {
    contentRef.current = content
  }, [content])

  useImperativeHandle<FileDownloadSource | null, FileDownloadSource | null>(
    downloadSourceRef,
    () =>
      isContentLoading || hasContentError
        ? null
        : { fileId: file.id, workspaceId, getContent: () => contentRef.current },
    [file.id, workspaceId, isContentLoading, hasContentError]
  )

  const buildSelectionContext = useCallback((): ChatContext | null => {
    const selection = editorRef.current?.getSelection()
    if (!selection?.text.trim()) return null
    const { text, startLine, endLine } = selection
    return {
      kind: 'file_selection',
      fileId: file.id,
      fileName: file.name,
      label: buildFileSelectionLabel(file.name, startLine, endLine),
      text: truncateSelectionText(text),
      startLine,
      endLine,
    }
  }, [file.id, file.name])

  useSelectionCopyBridge(containerRef, buildSelectionContext, workspaceId, !isContentLoading)

  /** The share follows a drag, so it is set on the element for the stylesheet to read. */
  useLayoutEffect(() => {
    sourceRef.current?.style.setProperty('--source-share', `${splitPct}%`)
  })

  useEffect(() => {
    if (!resizing) return
    const handleMove = (event: MouseEvent) => {
      const container = containerRef.current
      if (!container) return
      const rect = container.getBoundingClientRect()
      const rtl = getComputedStyle(container).direction === 'rtl'
      const width = rtl ? rect.right - event.clientX : event.clientX - rect.left
      setSplitPct(Math.min(SPLIT_MAX_PCT, Math.max(SPLIT_MIN_PCT, (width / rect.width) * 100)))
    }
    const handleUp = () => setResizing(false)
    document.addEventListener('mousemove', handleMove)
    document.addEventListener('mouseup', handleUp)
    document.body.style.cursor = 'ew-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.removeEventListener('mousemove', handleMove)
      document.removeEventListener('mouseup', handleUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [resizing])

  const handleSplitKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = readSeparatorKey(event)
    if (!key) return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'min' || key === 'max') {
      setSplitPct(key === 'min' ? SPLIT_MIN_PCT : SPLIT_MAX_PCT)
      return
    }
    const container = containerRef.current
    const rtl = container !== null && getComputedStyle(container).direction === 'rtl'
    const delta = (key === 'left' ? -1 : 1) * (rtl ? -1 : 1) * SPLIT_KEYBOARD_STEP_PCT
    setSplitPct((current) => Math.min(SPLIT_MAX_PCT, Math.max(SPLIT_MIN_PCT, current + delta)))
  }

  const handleEditorChange = useCallback(
    (value: string) => {
      contentRef.current = value
      setDraftContent(value)
    },
    [setDraftContent]
  )

  const handleSourceKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isSaveShortcut(event)) return
    event.preventDefault()
    void saveImmediately()
  }

  /** Whether pasting `pastedText` over the selections keeps the file within the editable size; warns when not. */
  const admitsPaste = (pastedText: string): boolean => {
    /* The editor pastes the whole text into every selection, never spreading it across them. */
    const admission = assessTextEditorPaste({
      pastedText,
      currentText: contentRef.current,
      selections: editorRef.current?.getSelectionRanges() ?? [],
      multiCursorPaste: 'full',
    })
    if (admission.accepted) return true
    toast.warning('Paste would make this file too large to edit', {
      description: `You can edit files up to ${formatPasteLimit(PASTE_LIMITS.TEXT_EDITOR_BYTES)}. For larger content, import or replace the file.`,
    })
    return false
  }

  const handlePasteCapture = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const pastedText = event.clipboardData.getData('text/plain')
    if (!pastedText || admitsPaste(pastedText)) return
    event.preventDefault()
    event.stopPropagation()
  }

  /**
   * Runs Cut or Copy as the native command on the focused editor, as the shortcuts do: the editor's
   * own handler copies every selection, and the copy carries the chat selection reference.
   */
  const runClipboardCommand = (command: 'cut' | 'copy') => {
    editorRef.current?.focus()
    document.execCommand(command)
  }

  const readOnly = isStreamInteractionLocked || !canEdit

  const contextActions = (): readonly MenuAction[] => {
    const editor = editorRef.current
    const hasSelection = editor?.getSelection() != null
    return [
      ...(onAddToChat
        ? [
            {
              id: 'add-to-chat',
              label: 'Add to Chat',
              icon: 'I073' as const,
              disabled: !hasSelection,
              onSelect: () => {
                const context = buildSelectionContext()
                if (context) onAddToChat(context)
              },
            },
          ]
        : []),
      ...(readOnly
        ? []
        : [
            {
              id: 'cut',
              label: 'Cut',
              icon: 'cut' as const,
              disabled: !hasSelection,
              separatorBefore: true,
              onSelect: () => runClipboardCommand('cut'),
            },
          ]),
      {
        id: 'copy',
        label: 'Copy',
        icon: 'I006',
        disabled: !hasSelection,
        separatorBefore: readOnly,
        onSelect: () => runClipboardCommand('copy'),
      },
      {
        id: 'copy-all',
        label: 'Copy all',
        icon: 'I006',
        onSelect: () => void navigator.clipboard.writeText(editor?.getText() ?? '').catch(() => {}),
      },
      ...(readOnly
        ? []
        : [
            {
              id: 'paste',
              label: 'Paste',
              icon: 'paste' as const,
              onSelect: () =>
                void navigator.clipboard
                  .readText()
                  .then((text) => {
                    if (!text || !admitsPaste(text)) return
                    editor?.replaceSelection(text)
                    editor?.focus()
                  })
                  .catch(() => {}),
            },
          ]),
      {
        id: 'select-all',
        label: 'Select all',
        icon: 'select-all',
        separatorBefore: true,
        onSelect: () => {
          editor?.selectAll()
          editor?.focus()
        },
      },
    ]
  }

  const previewType = resolvePreviewType(file.type, file.name)
  const iframeRendered = previewType === 'html' || previewType === 'svg'
  /**
   * A Sim page never shows its source: the rendered page is the file's face. Its record type decides
   * at once; content detection covers pages written before that type existed.
   */
  const trimmedContent = content.trimStart()
  /** A streamed page whose frontmatter has not arrived yet counts already, so its header never flashes. */
  const detectedSimPage =
    file.type === SIM_PAGE_CONTENT_TYPE ||
    (previewType === 'html' &&
      (isSimPageSource(content) ||
        (isStreamInteractionLocked && (trimmedContent === '' || trimmedContent.startsWith('-')))))
  const knownPage = useFileViewerStore((state) => state.pageFileIds.has(file.id))
  const rememberPage = useFileViewerStore((state) => state.rememberPage)
  /** Shared only once committed, before another viewer of the file can paint partial page source. */
  useLayoutEffect(() => {
    if (detectedSimPage) rememberPage(file.id)
  }, [detectedSimPage, file.id, rememberPage])
  const simPage = detectedSimPage || knownPage
  /** A file with nothing to draw is its text, whatever its host asked for. */
  const mode = simPage
    ? 'preview'
    : previewType === null || (isStreamInteractionLocked && iframeRendered)
      ? 'editor'
      : previewMode
  const showEditor = mode !== 'preview'
  const showPreview = mode !== 'editor'
  /** The editor reads its language once, so a rename to another kind of file opens a new one. */
  const language = languageOf(file)
  const openFind = useCallback(() => editorRef.current?.openFind(), [])
  useFindShortcut({
    enabled: enableFind && showEditor,
    surfaceRef: containerRef,
    onOpen: openFind,
  })

  if (hasContentError)
    return <PreviewError label='file' error={contentError ?? 'Failed to load file content'} />
  if (isContentLoading) return null

  return (
    <div className={styles.editor}>
      {showEditor && (
        <FileControls side='start'>
          <FindButton onOpen={openFind} />
        </FileControls>
      )}
      <div ref={containerRef} className={styles.panes} data-resizing={resizing || undefined}>
        {showEditor && (
          <div
            ref={sourceRef}
            id={sourcePaneId}
            className={styles.source}
            data-split={showPreview || undefined}
            data-paste-max-bytes={PASTE_LIMITS.TEXT_EDITOR_BYTES}
            data-paste-projects-text-result='true'
            onPasteCapture={handlePasteCapture}
            onKeyDownCapture={handleSourceKeyDownCapture}
          >
            <ContextMenu label='Editor' actions={contextActions}>
              <div className={styles.code}>
                <CodeEditor
                  key={`${file.id}:${language}`}
                  ref={editorRef}
                  value={content}
                  fileName={file.name}
                  language={language}
                  readOnly={readOnly}
                  onChange={handleEditorChange}
                  autoFocus={autoFocus}
                  followOutput={isStreamInteractionLocked && !disableStreamingAutoScroll}
                />
              </div>
            </ContextMenu>
          </div>
        )}
        {showEditor && showPreview && (
          <div
            className={styles.divider}
            onMouseDown={() => setResizing(true)}
            onKeyDown={handleSplitKeyDown}
            tabIndex={0}
            role='separator'
            aria-orientation='vertical'
            aria-label='Resize split'
            aria-controls={sourcePaneId}
            aria-valuemin={SPLIT_MIN_PCT}
            aria-valuemax={SPLIT_MAX_PCT}
            aria-valuenow={splitPct}
            aria-valuetext={`${Math.round(splitPct)}% source, ${Math.round(100 - splitPct)}% preview`}
          />
        )}
        {showPreview && (
          <div className={styles.preview}>
            <PreviewPanel
              // Each stream starts its preview afresh, but a CSV keeps no state a stream could stale.
              key={
                previewContextKey && previewType !== 'csv'
                  ? `${file.id}:${previewContextKey}`
                  : file.id
              }
              content={content}
              mimeType={file.type}
              filename={file.name}
              workspaceId={workspaceId}
              fileId={file.id}
              fileKey={file.key}
              isStreaming={isStreamInteractionLocked}
              readOnly={!canEdit}
            />
          </div>
        )}
      </div>
    </div>
  )
}
