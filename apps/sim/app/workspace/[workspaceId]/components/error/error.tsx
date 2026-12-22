'use client'

import { type ReactNode, useEffect } from 'react'
import { Chip, pageHeadingClassName } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useReportBoundaryError } from '@/hooks/use-report-boundary-error'

/** Props shape required by Next.js error boundary files (`error.tsx`). */
export interface ErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

export interface ErrorStateProps extends ErrorBoundaryProps {
  title: string
  description: string
  loggerName: string
  /** Extra action buttons rendered before the default "Try again". */
  children?: ReactNode
}

interface ErrorShellProps {
  title: string
  description: string
  /** `h1` when this state is the whole page (access denied, not found); `h2` inside a page. */
  headingLevel?: 'h1' | 'h2'
  /** Action chips. Omit for a state the reader cannot act on. */
  children?: ReactNode
}

/**
 * The one centered page state: error boundaries, not-found pages, a missing
 * resource and denied access all render it. A page heading, a muted line, and
 * an optional row of action chips.
 */
export function ErrorShell({
  title,
  description,
  headingLevel: Heading = 'h2',
  children,
}: ErrorShellProps) {
  return (
    <div className='flex h-full flex-1 items-center justify-center bg-[var(--bg)] px-6 py-12'>
      <div className='flex w-full max-w-md flex-col items-center gap-3 text-center'>
        <div className='flex flex-col items-center gap-0.5'>
          <Heading className={pageHeadingClassName}>{title}</Heading>
          <p className='text-sm text-[var(--text-muted)]'>{description}</p>
        </div>
        {children && (
          <div className='flex flex-wrap items-center justify-center gap-2 pt-1'>{children}</div>
        )}
      </div>
    </div>
  )
}

/**
 * Workspace error boundary view. Logs and reports the error once per occurrence and renders
 * `ErrorShell` with a primary "Try again" action. Pass extra buttons (e.g. "Go
 * back") via `children` — they render before the "Try again" button.
 */
export function ErrorState({
  error,
  reset,
  title,
  description,
  loggerName,
  children,
}: ErrorStateProps) {
  useEffect(() => {
    createLogger(loggerName).error(`${loggerName} error:`, {
      error: error.message,
      digest: error.digest,
    })
  }, [error.message, error.digest, loggerName])
  useReportBoundaryError({ error, boundary: loggerName })

  return (
    <ErrorShell title={title} description={description}>
      {children}
      <Chip variant='primary' onClick={reset}>
        Try again
      </Chip>
    </ErrorShell>
  )
}
