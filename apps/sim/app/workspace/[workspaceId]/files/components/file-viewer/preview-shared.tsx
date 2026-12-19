'use client'

import { Component, type ErrorInfo, memo, type ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { isApiClientError } from '@/lib/api/client/errors'
import { FileDisplayError } from '@/lib/file-parsers/display-error'
import { ZipBombError } from '@/lib/file-parsers/ooxml-limits'
import { FileTextSizeError } from '@/lib/uploads/client/text-content'
import { getFileExtension } from '@/lib/uploads/utils/file'

const logger = createLogger('FilePreview')

interface UnsupportedPreviewProps {
  name: string
  reason?: string
}

/**
 * Terminal fallback for a file this app cannot render — either the format has no
 * viewer at all, or a viewer that was expected to work failed (e.g. a HEIC whose
 * server-side derivative could not be produced).
 */
export const UnsupportedPreview = memo(function UnsupportedPreview({
  name,
  reason,
}: UnsupportedPreviewProps) {
  const ext = getFileExtension(name)

  return (
    <div className='flex flex-1 flex-col items-center justify-center gap-[8px]'>
      <p className='text-[14px] text-[var(--text-primary)]'>
        Preview not available{reason ? '' : ext ? ` for .${ext} files` : ' for this file'}
      </p>
      <p className='text-[var(--text-muted)] text-small'>
        {reason ?? 'Download this file to view it'}
      </p>
    </div>
  )
})

export function PreviewError({ label, error }: { label: string; error: string }) {
  return (
    <div className='flex flex-1 flex-col items-center justify-center gap-[8px]'>
      <p className='text-[14px] text-[var(--text-primary)]'>Failed to preview {label}</p>
      <p className='text-[var(--text-muted)] text-small'>{error}</p>
    </div>
  )
}

interface PreviewNoticeProps {
  children: ReactNode
}

/** One line above a preview saying why it differs from the file's own rendering. */
export function PreviewNotice({ children }: PreviewNoticeProps) {
  return (
    <p
      role='status'
      className='shrink-0 break-words border-[var(--border)] border-b px-4 py-2 text-[var(--text-body)] text-small'
    >
      {children}
    </p>
  )
}

interface PreviewEmptyProps {
  message?: string
}

/** Shown in place of a preview with nothing to show, such as a sheet with no values. */
export function PreviewEmpty({ message = 'No data to display' }: PreviewEmptyProps) {
  return (
    <div className='flex min-h-0 flex-1 items-center justify-center p-6'>
      <p className='text-[var(--text-muted)] text-small'>{message}</p>
    </div>
  )
}

/** Shown in place of a preview whose file holds no bytes. */
export function PreviewEmptyFile() {
  return <PreviewEmpty message='This file is empty' />
}

interface PreviewErrorBoundaryProps {
  /** Format label shown in the fallback, e.g. "PDF". */
  label: string
  children: ReactNode
}

interface PreviewErrorBoundaryState {
  hasError: boolean
  error?: Error
}

/**
 * Error boundary for preview renderers. Catches render-time crashes (including
 * a preview module whose dynamic import rejected) and degrades to the standard
 * PreviewError fallback instead of unwinding to the route-level error boundary
 * and replacing the whole workspace view.
 *
 * Callers must `key` this boundary by the identity of the rendered content
 * (the fetched buffer, not its version) — the error state resets only via remount, so
 * keying the child alone would leave a tripped boundary stuck on the fallback.
 */
export class PreviewErrorBoundary extends Component<
  PreviewErrorBoundaryProps,
  PreviewErrorBoundaryState
> {
  public state: PreviewErrorBoundaryState = {
    hasError: false,
  }

  public static getDerivedStateFromError(error: Error): PreviewErrorBoundaryState {
    return { hasError: true, error }
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    logger.error('Preview crashed', {
      label: this.props.label,
      error: error.message,
      componentStack: errorInfo.componentStack,
    })
  }

  public render() {
    if (this.state.hasError) {
      return (
        <PreviewError label={this.props.label} error={previewFailureReason(this.state.error)} />
      )
    }

    return this.props.children
  }
}

const DAMAGED_FILE = "This file is damaged or can't be displayed."

/** A file whose bytes could not be fetched, for a reason the reader cannot act on. */
export const FILE_LOAD_FAILED = "Couldn't load this file."

/**
 * A viewer's own code, or the PDF worker, that failed to download, as after a deploy or on a
 * flaky network. It says nothing about the file, so it must not be reported as a damaged one.
 */
function isCodeLoadFailure(error: unknown): boolean {
  const { name, message } = toError(error)
  return (
    name === 'ChunkLoadError' ||
    /loading chunk|dynamically imported module|importing a module script failed|fake worker/i.test(
      message
    )
  )
}

/**
 * The reason shown under "Failed to preview …" when a viewer could not read or draw a file. Only
 * a message written for the reader passes through; anything else is a library's internal text,
 * which the caller logs, so every viewer words the same failure the same way.
 */
export function previewFailureReason(error: unknown): string {
  if (error instanceof FileDisplayError) return error.message
  if (error instanceof ZipBombError) return 'This file is too large to preview.'
  if (isCodeLoadFailure(error)) return "Couldn't load the viewer. Reload the page."
  return DAMAGED_FILE
}

/** The reason shown for a preview whose bytes could not be fetched. */
export function fetchFailureReason(error: Error): string {
  if (error instanceof FileDisplayError || error instanceof FileTextSizeError) return error.message
  if (isApiClientError(error) && error.status === 404) return 'This file is no longer available.'
  return FILE_LOAD_FAILED
}

/**
 * The reason for a preview whose bytes could not be fetched, or that failed to render them.
 * Viewers keep the error they caught as is, so the wording is decided here and nowhere else.
 */
export function resolvePreviewError(
  fetchError: Error | null,
  renderError: Error | null
): string | null {
  if (fetchError) return fetchFailureReason(fetchError)
  return renderError ? previewFailureReason(renderError) : null
}

/** Behind an image, so its transparent parts read as such and dark artwork shows on a dark page. */
export const TRANSPARENCY_GRID =
  'bg-[image:repeating-conic-gradient(var(--surface-7)_0_25%,var(--surface-2)_0_50%)] bg-[length:16px_16px]'

/** Canonical content-area loading spinner, matching the rest of the app. */
const PREVIEW_LOADING_SPINNER = (
  <Loader className='size-[20px] text-[var(--text-secondary)]' animate />
)

/**
 * Canonical loading overlay for previews that render into a `--surface-1`
 * canvas. Absolutely covers the canvas (with `z-10` so it paints above
 * in-flow render targets) with a centered spinner until the preview is ready.
 */
export const PREVIEW_LOADING_OVERLAY = (
  <div className='absolute inset-0 z-10 flex items-center justify-center bg-[var(--surface-1)]'>
    {PREVIEW_LOADING_SPINNER}
  </div>
)

interface PreviewLoadingFrameProps {
  /** Layout/sizing-only classes for the in-flow frame (e.g. `h-full`, `flex-1`). */
  className?: string
  /** Background token matching the loaded sibling's canvas. Defaults to `--bg`. */
  tone?: 'bg' | 'surface'
}

/**
 * Canonical in-flow loading frame with a centered spinner, shown while a
 * preview is fetching or rendering. The `tone` must match the background of
 * the loaded state it is standing in for, so mount completion does not flash
 * a different token.
 */
export function PreviewLoadingFrame({ className, tone = 'bg' }: PreviewLoadingFrameProps) {
  return (
    <div
      className={cn(
        'flex items-center justify-center',
        tone === 'surface' ? 'bg-[var(--surface-1)]' : 'bg-[var(--bg)]',
        className
      )}
    >
      {PREVIEW_LOADING_SPINNER}
    </div>
  )
}
