'use client'

import { Component, type ErrorInfo, memo, type ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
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

/** Shown in place of a preview whose file holds no content. */
export function PreviewEmpty() {
  return (
    <div className='flex min-h-0 flex-1 items-center justify-center p-6'>
      <p className='text-[var(--text-muted)] text-small'>No data to display</p>
    </div>
  )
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
        <PreviewError
          label={this.props.label}
          error={this.state.error?.message ?? 'An unexpected error occurred'}
        />
      )
    }

    return this.props.children
  }
}

export function resolvePreviewError(
  fetchError: Error | null,
  renderError: string | null
): string | null {
  // A doc whose compiled artifact never appeared (the binary query exhausted its
  // "still generating" polls) — usually a source that failed to compile or a
  // legacy file with no artifact. Give a clear, actionable message instead of a
  // generic fetch error.
  if (fetchError?.name === 'DocNotReadyError') {
    return 'Failed to generate this preview. Generate the file again.'
  }
  if (fetchError) return fetchError.message
  return renderError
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
