'use client'

import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Music } from '@sim/emcn/icons'
import { generateShortId } from '@sim/utils/id'
import dynamic from 'next/dynamic'
import type { FileDownloadSource } from '@/lib/uploads/client/download'
import {
  MAX_TEXT_PREVIEW_BYTES,
  TEXT_PREVIEW_SIZE_MESSAGE,
} from '@/lib/uploads/client/text-content'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { resolveMediaMimeType } from '@/lib/uploads/utils/file'
import { ArchivePreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/archive-preview'
import {
  isCsvStreamOnly,
  isMarkdownFile,
  isTextEditable,
  type PreviewMode,
  resolvePreviewType,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-capabilities'
import { ReadOnlySource } from '@/app/workspace/[workspaceId]/files/components/file-viewer/read-only-source'
import { useStoredBytesProbe } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-stored-bytes-probe'
import {
  useWorkspaceFileBinary,
  useWorkspaceFileContent,
  useWorkspaceFileSampleKind,
  useWorkspaceImageDimensionsAdapter,
} from '@/hooks/queries/workspace-files'
import {
  createWorkspaceFileContentSource,
  type FileContentSource,
  FileContentSourceProvider,
  useFileContentSource,
} from '@/hooks/use-file-content-source'
import { CsvTablePreview } from './csv-table-preview'
import { DocxPreview } from './docx-preview'
import { type FileCategory, resolveFileCategory } from './file-category'
import { ImagePreview } from './image-preview'
import { PptxPreview } from './pptx-preview'
import { PreviewPanel } from './preview-panel'
import {
  FILE_LOAD_FAILED,
  PREVIEW_LOADING_OVERLAY,
  PreviewEmptyFile,
  PreviewError,
  PreviewErrorBoundary,
  PreviewLoadingFrame,
  resolvePreviewError,
  UnsupportedPreview,
} from './preview-shared'
import { TextEditor } from './text-editor'
import { useDocPreviewBinary } from './use-doc-preview-binary'
import { XlsxPreview } from './xlsx-preview'

const PdfViewerCore = dynamic(() => import('./pdf-viewer').then((m) => m.PdfViewerCore), {
  ssr: false,
  loading: () => <PreviewLoadingFrame className='flex-1' tone='surface' />,
})

const RichMarkdownEditor = dynamic(
  () => import('./rich-markdown-editor/rich-markdown-editor').then((m) => m.RichMarkdownEditor),
  { ssr: false, loading: () => <PreviewLoadingFrame className='flex flex-1 flex-col' /> }
)

/** Formats whose viewer renders the fetched bytes, so a file holding none never renders. */
const BINARY_CATEGORIES: ReadonlySet<FileCategory> = new Set<FileCategory>([
  'pdf-previewable',
  'docx-previewable',
  'pptx-previewable',
  'xlsx-previewable',
  'image-previewable',
  'audio-previewable',
  'video-previewable',
])

interface FileViewerProps {
  file: WorkspaceFileRecord
  workspaceId: string
  /**
   * Content source for this view. Defaults to a workspace-scoped source derived from `workspaceId`;
   * the public share page passes a token-scoped source. Provided to descendants (renderers, embedded
   * images) via {@link FileContentSourceProvider}.
   */
  contentSource?: FileContentSource
  canEdit: boolean
  /**
   * Render a read-only preview with no editing affordances. Text files render
   * through {@link PreviewPanel} (or {@link ReadOnlySource}) instead of the editable
   * {@link TextEditor}. Used by the public share page.
   */
  readOnly?: boolean
  previewMode?: PreviewMode
  autoFocus?: boolean
  onDirtyChange?: (isDirty: boolean) => void
  onSaveStatusChange?: (
    status: 'idle' | 'saving' | 'saved' | 'error',
    retry?: () => Promise<void>
  ) => void
  /** Receives why a save was refused; text files only. */
  onSaveError?: (error: unknown) => void
  /** Replaces the file's own preview pane, for an owner with a richer view of the file. */
  preview?: ReactNode
  /** Which side of a split the source takes; `end` puts it after the preview. */
  sourceSide?: 'start' | 'end'
  saveRef?: React.MutableRefObject<(() => Promise<void>) | null>
  downloadSourceRef?: React.MutableRefObject<FileDownloadSource | null>
  discardRef?: React.MutableRefObject<(() => void) | null>
  streamingContent?: string
  isAgentEditing?: boolean
  streamIsIncremental?: boolean
  streamOperation?: string
  disableStreamingAutoScroll?: boolean
  previewContextKey?: string
  /**
   * Opt this surface into live collaborative editing (markdown files only). Set by the
   * Files page; the agent/Chat surface leaves it off so collaboration and agent-streaming
   * never target one editor. See {@link RichMarkdownEditorProps.collaborative}.
   */
  collaborative?: boolean
  /**
   * Called with the file id and the markdown document's leading-heading text once the user finishes
   * that heading while the file is still untitled, so the caller can name the file after it. Only wired
   * for the editable markdown editor.
   */
  onDeriveTitleFromHeading?: (fileId: string, headingText: string) => void
  /**
   * Let the open file claim Cmd/Ctrl+F and show a Find button: Markdown, PDF, Word, and code or text
   * files. Set wherever the file is the whole pane the user is reading — the Files page, the
   * mothership file view, the public share page. Left off for the streaming-file preview, which is a
   * pane beside a conversation that owns its own find. See {@link RichMarkdownEditorProps.enableFind}.
   */
  enableFind?: boolean
}

export function FileViewer(props: FileViewerProps) {
  const { contentSource, workspaceId } = props
  // A caller-supplied contentSource means the adapter is unused (and its `workspaceId` may be a share token).
  const imageDimensions = useWorkspaceImageDimensionsAdapter(workspaceId, {
    enabled: !contentSource,
  })
  const source = useMemo(
    () => contentSource ?? createWorkspaceFileContentSource(workspaceId, imageDimensions),
    [contentSource, workspaceId, imageDimensions]
  )
  return (
    <FileContentSourceProvider value={source}>
      <FileViewerContent {...props} />
    </FileContentSourceProvider>
  )
}

function FileViewerContent({
  file,
  workspaceId,
  canEdit,
  readOnly = false,
  previewMode,
  autoFocus,
  onDirtyChange,
  onSaveStatusChange,
  onSaveError,
  preview,
  sourceSide,
  saveRef,
  downloadSourceRef,
  discardRef,
  streamingContent,
  isAgentEditing,
  streamIsIncremental,
  streamOperation,
  disableStreamingAutoScroll = false,
  previewContextKey,
  collaborative,
  onDeriveTitleFromHeading,
  enableFind = false,
}: FileViewerProps) {
  const category = resolveFileCategory(file.type, file.name)

  if (category === 'text-editable') {
    if (isCsvStreamOnly(file)) {
      return readOnly ? (
        <UnsupportedPreview name={file.name} reason={TEXT_PREVIEW_SIZE_MESSAGE} />
      ) : (
        <CsvTablePreview key={file.id} file={file} workspaceId={workspaceId} />
      )
    }
    if (!isTextEditable(file)) {
      return <UnsupportedPreview name={file.name} reason={TEXT_PREVIEW_SIZE_MESSAGE} />
    }
    if (readOnly) {
      // Markdown renders through the inline rich editor (non-editable) so the public share
      // surface matches the in-app reading experience; canEdit={false} disables autosave,
      // the bubble menu, and every other editing affordance.
      if (isMarkdownFile(file)) {
        return (
          <RichMarkdownEditor
            key={file.id}
            file={file}
            workspaceId={workspaceId}
            canEdit={false}
            enableFind={enableFind}
          />
        )
      }
      return (
        <ReadOnlyTextPreview
          file={file}
          workspaceId={workspaceId}
          autoFocus={autoFocus}
          enableFind={enableFind}
        />
      )
    }
    if (isMarkdownFile(file)) {
      return (
        <RichMarkdownEditor
          key={file.id}
          file={file}
          workspaceId={workspaceId}
          canEdit={canEdit}
          autoFocus={autoFocus}
          onDirtyChange={onDirtyChange}
          onSaveStatusChange={onSaveStatusChange}
          saveRef={saveRef}
          downloadSourceRef={downloadSourceRef}
          discardRef={discardRef}
          streamingContent={streamingContent}
          isAgentEditing={isAgentEditing}
          streamIsIncremental={streamIsIncremental}
          streamOperation={streamOperation}
          disableStreamingAutoScroll={disableStreamingAutoScroll}
          previewContextKey={previewContextKey}
          collaborative={collaborative}
          onDeriveTitleFromHeading={onDeriveTitleFromHeading}
          enableFind={enableFind}
        />
      )
    }

    return (
      <TextEditor
        file={file}
        workspaceId={workspaceId}
        canEdit={canEdit}
        previewMode={previewMode ?? 'editor'}
        autoFocus={autoFocus}
        onDirtyChange={onDirtyChange}
        onSaveStatusChange={onSaveStatusChange}
        onSaveError={onSaveError}
        preview={preview}
        sourceSide={sourceSide}
        saveRef={saveRef}
        discardRef={discardRef}
        streamingContent={streamingContent}
        isAgentEditing={isAgentEditing}
        disableStreamingAutoScroll={disableStreamingAutoScroll}
        previewContextKey={previewContextKey}
        enableFind={enableFind}
      />
    )
  }

  /**
   * Settled before the viewer mounts, so one that measures its container on mount never mounts
   * without it. A file the agent is writing, or has not stored yet (no key), keeps its viewer's
   * loading state.
   */
  if (BINARY_CATEGORIES.has(category) && file.size === 0 && file.key && !isAgentEditing) {
    return <PreviewEmptyFile />
  }

  if (category === 'pdf-previewable') {
    return (
      <PdfPreview key={file.id} file={file} workspaceId={workspaceId} enableFind={enableFind} />
    )
  }

  if (category === 'image-previewable') {
    return <ImagePreview key={file.key} file={file} workspaceId={workspaceId} />
  }

  if (category === 'audio-previewable') {
    return <MediaPreview key={file.id} file={file} workspaceId={workspaceId} kind='audio' />
  }

  if (category === 'video-previewable') {
    return <MediaPreview key={file.id} file={file} workspaceId={workspaceId} kind='video' />
  }

  if (category === 'docx-previewable') {
    return (
      <DocxPreview key={file.id} file={file} workspaceId={workspaceId} enableFind={enableFind} />
    )
  }

  if (category === 'pptx-previewable') {
    return <PptxPreview key={file.id} file={file} workspaceId={workspaceId} />
  }

  if (category === 'xlsx-previewable') {
    return <XlsxPreview key={file.id} file={file} workspaceId={workspaceId} />
  }

  return (
    <UnknownTypePreview
      file={file}
      workspaceId={workspaceId}
      autoFocus={autoFocus}
      enableFind={enableFind}
    />
  )
}

interface UnknownTypePreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
  autoFocus?: boolean
  enableFind: boolean
}

/**
 * A file of no type the viewer knows, shown by what its first bytes are. Subtitles, logs, scripts
 * and data files often arrive with no text type, so text shows as read-only text; it stays
 * read-only because nothing says how the file may be written. A zip archive, including bundles
 * such as `.plugin` and `.skill`, lists its files where the source serves byte ranges. Anything
 * else offers a download.
 */
const UnknownTypePreview = memo(function UnknownTypePreview({
  file,
  workspaceId,
  autoFocus,
  enableFind,
}: UnknownTypePreviewProps) {
  const source = useFileContentSource()
  const kind = useWorkspaceFileSampleKind(workspaceId, file.id, file.key, {
    enabled: file.size > 0,
  })

  const sampleError = resolvePreviewError(kind.error, null)
  if (sampleError) return <PreviewError label='file' error={sampleError} />
  if (kind.isLoading) {
    return <PreviewLoadingFrame className='min-h-0 flex-1' />
  }
  if (kind.data === 'text' && file.size <= MAX_TEXT_PREVIEW_BYTES) {
    return (
      <ReadOnlyTextPreview
        file={file}
        workspaceId={workspaceId}
        autoFocus={autoFocus}
        enableFind={enableFind}
      />
    )
  }
  if (kind.data === 'zip' && source.servesByteRanges)
    return <ArchivePreview file={file} workspaceId={workspaceId} />
  return <UnsupportedPreview name={file.name} />
})

/**
 * Read-only text/markdown/code preview. Renders rich types (markdown, csv, svg,
 * mermaid, html) through {@link PreviewPanel} and plain text/code through {@link ReadOnlySource}.
 * Fetches content through the active content source, so it works for both
 * workspace files and public share links.
 */
const ReadOnlyTextPreview = memo(function ReadOnlyTextPreview({
  file,
  workspaceId,
  autoFocus,
  enableFind,
}: {
  file: WorkspaceFileRecord
  workspaceId: string
  autoFocus?: boolean
  enableFind: boolean
}) {
  const {
    data: content,
    isLoading,
    error,
  } = useWorkspaceFileContent(workspaceId, file.id, file.key)

  const resolvedError = resolvePreviewError((error as Error | null) ?? null, null)
  if (resolvedError) return <PreviewError label='file' error={resolvedError} />
  if (isLoading || content == null) return <PreviewLoadingFrame className='min-h-0 flex-1' />

  if (resolvePreviewType(file.type, file.name)) {
    return (
      <div className='flex min-h-0 w-full flex-1 flex-col overflow-auto'>
        <PreviewPanel
          content={content}
          mimeType={file.type}
          filename={file.name}
          workspaceId={workspaceId}
          fileId={file.id}
          fileKey={file.key}
          readOnly
        />
      </div>
    )
  }

  return (
    <ReadOnlySource
      key={file.id}
      content={content}
      name={file.name}
      type={file.type}
      autoFocus={autoFocus}
      enableFind={enableFind}
    />
  )
})

const PdfPreview = memo(function PdfPreview({
  file,
  workspaceId,
  enableFind,
}: {
  file: WorkspaceFileRecord
  workspaceId: string
  enableFind: boolean
}) {
  const preview = useDocPreviewBinary(workspaceId, file)

  /** One id per buffer: new bytes remount the viewer and clear a caught error, equal bytes do not. */
  const bufferId = useMemo(() => generateShortId(), [preview.data])

  const error = resolvePreviewError(preview.error, null)
  if (error) return <PreviewError label='PDF' error={error} />

  if (!preview.data) return <PreviewLoadingFrame className='flex-1' tone='surface' />

  return (
    <PreviewErrorBoundary key={bufferId} label='PDF'>
      <PdfViewerCore buffer={preview.data} filename={file.name} enableFind={enableFind} />
    </PreviewErrorBoundary>
  )
})

function useBlobUrl(workspaceId: string, fileId: string, fileKey: string) {
  const { data: fileData, isLoading, error } = useWorkspaceFileBinary(workspaceId, fileId, fileKey)
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const blobUrlRef = useRef<string | null>(null)

  const replaceBlobUrl = useCallback((nextUrl: string | null) => {
    const previousUrl = blobUrlRef.current
    blobUrlRef.current = nextUrl
    setBlobUrl(nextUrl)
    if (previousUrl && previousUrl !== nextUrl) URL.revokeObjectURL(previousUrl)
  }, [])

  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current)
        blobUrlRef.current = null
      }
    }
  }, [])

  return { fileData, isLoading, error, blobUrl, replaceBlobUrl }
}

interface MediaPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
  kind: 'audio' | 'video'
}

/**
 * Audio and video preview. Where the content source answers byte ranges the player streams straight
 * from its URL, so playback and seeking start while the file downloads, at any size. Elsewhere the
 * file is fetched whole into a blob first.
 */
const MediaPreview = memo(function MediaPreview({ file, workspaceId, kind }: MediaPreviewProps) {
  const source = useFileContentSource()
  if (!source.servesByteRanges) {
    return <BufferedMediaPreview file={file} workspaceId={workspaceId} kind={kind} />
  }
  /** `v` lets the browser cache the bytes across re-opens; a content write moves the key. */
  const src = source.buildUrl(file.key, {
    version: Number(new Date(file.updatedAt)) || file.size,
  })
  /** Keyed by URL so a re-resolved key starts the player, and its load state, afresh. */
  return (
    <StreamedMediaPlayer key={src} src={src} file={file} workspaceId={workspaceId} kind={kind} />
  )
})

function StreamedMediaPlayer({
  src,
  file,
  workspaceId,
  kind,
}: MediaPreviewProps & { src: string }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'unplayable' | 'unavailable'>(
    'loading'
  )
  const probeStoredBytes = useStoredBytesProbe({ workspaceId, fileId: file.id })
  const diagnosing = useRef(false)

  /** Bytes that are there but would not play are the browser's format support. */
  const handleError = useCallback(async () => {
    if (diagnosing.current) return
    diagnosing.current = true
    setStatus((await probeStoredBytes(src)) ? 'unplayable' : 'unavailable')
  }, [src, probeStoredBytes])

  /**
   * The element starts loading as soon as it is in the document, which can be before hydration
   * attaches its listeners — a small file then finishes before `loadedmetadata` is heard. Reading
   * the element's own state on mount covers what the listeners missed.
   */
  const syncWithElement = useCallback(
    (media: HTMLMediaElement | null) => {
      if (!media || status !== 'loading') return
      if (media.error) void handleError()
      else if (media.readyState >= HTMLMediaElement.HAVE_METADATA) setStatus('ready')
    },
    [status, handleError]
  )

  if (status === 'unplayable') {
    return (
      <UnsupportedPreview
        name={file.name}
        reason={`This ${kind} cannot be played in your browser. Download it instead.`}
      />
    )
  }
  if (status === 'unavailable') {
    return <PreviewError label={kind} error={FILE_LOAD_FAILED} />
  }

  return (
    <MediaPlayer
      file={file}
      kind={kind}
      src={src}
      loading={status === 'loading'}
      mediaRef={syncWithElement}
      onLoadedMetadata={() => setStatus('ready')}
      onError={handleError}
    />
  )
}

/** Fetches the whole file into a blob, for content sources that send only whole bodies. */
function BufferedMediaPreview({ file, workspaceId, kind }: MediaPreviewProps) {
  const {
    fileData,
    isLoading,
    error: fetchError,
    blobUrl,
    replaceBlobUrl,
  } = useBlobUrl(workspaceId, file.id, file.key)

  const mediaType = resolveMediaMimeType(file.type, file.name, kind)

  useEffect(() => {
    if (!fileData) return
    replaceBlobUrl(URL.createObjectURL(new Blob([fileData], { type: mediaType })))
  }, [fileData, mediaType, replaceBlobUrl])

  const error = blobUrl !== null ? null : resolvePreviewError(fetchError, null)
  if (error) return <PreviewError label={kind} error={error} />

  if (isLoading && !blobUrl) {
    return <PreviewLoadingFrame className='h-full' tone='surface' />
  }

  return <MediaPlayer file={file} kind={kind} src={blobUrl} />
}

interface MediaPlayerProps {
  file: WorkspaceFileRecord
  kind: 'audio' | 'video'
  src: string | null
  /** Covers the player until it can describe the media, for players that load in place. */
  loading?: boolean
  mediaRef?: (media: HTMLMediaElement | null) => void
  onLoadedMetadata?: () => void
  onError?: () => void
}

/** A video takes the page's width at 16:9, so it keeps one size before and after its metadata loads. */
function MediaPlayer({
  file,
  kind,
  src,
  loading,
  mediaRef,
  onLoadedMetadata,
  onError,
}: MediaPlayerProps) {
  if (kind === 'audio') {
    return (
      <div className='relative flex h-full flex-col items-center justify-center gap-4 bg-[var(--surface-1)] p-8'>
        <div className='flex flex-col items-center gap-2 text-center'>
          <Music className='size-8 text-[var(--text-muted)]' />
          <p className='text-sm text-[var(--text-primary)]'>{file.name}</p>
        </div>
        {src && (
          // eslint-disable-next-line jsx-a11y/media-has-caption -- audio from workspace files
          <audio
            ref={mediaRef}
            src={src}
            controls
            className='w-full max-w-[480px]'
            onLoadedMetadata={onLoadedMetadata}
            onError={onError}
          />
        )}
        {loading && PREVIEW_LOADING_OVERLAY}
      </div>
    )
  }

  return (
    <div className='relative h-full overflow-y-auto overscroll-contain bg-[var(--surface-1)]'>
      {src && (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- video from workspace files
        <video
          ref={mediaRef}
          src={src}
          controls
          className='block aspect-video w-full object-contain'
          onLoadedMetadata={onLoadedMetadata}
          onError={onError}
        />
      )}
      {loading && PREVIEW_LOADING_OVERLAY}
    </div>
  )
}
