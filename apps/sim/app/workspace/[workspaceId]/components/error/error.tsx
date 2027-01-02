'use client'

import { type ReactNode, useEffect } from 'react'
import { Chip, ChipLink, pageHeadingClassName } from '@sim/emcn'
import { ArrowLeft, RefreshCw } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'
import { useCanGoBack } from '@/hooks/use-can-go-back'
import { useReportBoundaryError } from '@/hooks/use-report-boundary-error'

/** Props shape required by Next.js error boundary files (`error.tsx`). */
export interface ErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

export interface ErrorStateProps extends ErrorBoundaryProps {
  title: string
  loggerName: string
  /** The list a record route came from: renders a Back link before "Try again". */
  backHref?: string
}

interface ErrorShellProps {
  title: string
  description?: string
  /** `h1` when this state is the whole page (access denied, not found); `h2` inside a page. */
  headingLevel?: 'h1' | 'h2'
  /** Action chips. Omit for a state the reader cannot act on. */
  children?: ReactNode
}

/**
 * The one whole-page state: error boundaries, not-found pages, a missing
 * resource and denied access all render it. A page heading, a muted line, and
 * an optional row of action chips, left-aligned in the page column under an
 * empty header bar, so the title lines up with every other page title.
 */
export function ErrorShell({
  title,
  description,
  headingLevel: Heading = 'h2',
  children,
}: ErrorShellProps) {
  return (
    <div className='flex h-full flex-1 flex-col bg-[var(--bg)]'>
      {/* An empty header bar, so the title sits on the same line as every page title below its bar. */}
      <div className={PAGE_HEADER_BAR} aria-hidden='true'>
        <div className={HEADER_ACTION_CLUSTER} />
      </div>
      <div className='px-4 pb-page-block md:px-page-inline'>
        <div className='mx-auto flex w-full max-w-page flex-col items-start gap-4'>
          <div className='flex max-w-md flex-col gap-0.5'>
            <Heading className={pageHeadingClassName}>{title}</Heading>
            {description && <p className='text-sm text-[var(--text-muted)]'>{description}</p>}
          </div>
          {children && <div className='flex flex-wrap items-center gap-2'>{children}</div>}
        </div>
      </div>
    </div>
  )
}

interface NotFoundStateProps {
  /** Where Go to Home leads: the workspace or organization home. */
  homeHref: string
}

/**
 * The shell 404 for a `not-found.tsx`: Back when there is history to go back
 * to, and Go to Home to `homeHref`.
 */
export function NotFoundState({ homeHref }: NotFoundStateProps) {
  const canGoBack = useCanGoBack()

  return (
    <ErrorShell
      headingLevel='h1'
      title='Page not found'
      description="This page doesn't exist or has been moved."
    >
      {canGoBack && (
        <Chip leftIcon={ArrowLeft} size='md' edge='start' onClick={() => window.history.back()}>
          Back
        </Chip>
      )}
      <ChipLink href={homeHref} variant='primary'>
        Go to Home
      </ChipLink>
    </ErrorShell>
  )
}

/**
 * Workspace error boundary view. Logs and reports the error once per occurrence and renders
 * `ErrorShell` with a primary "Try again" action, after a Back link to `backHref` when given.
 */
export function ErrorState({ error, reset, title, loggerName, backHref }: ErrorStateProps) {
  useEffect(() => {
    createLogger(loggerName).error(`${loggerName} error:`, {
      error: error.message,
      digest: error.digest,
    })
  }, [error.message, error.digest, loggerName])
  useReportBoundaryError({ error, boundary: loggerName })

  return (
    <ErrorShell title={title}>
      {backHref && (
        <ChipLink href={backHref} leftIcon={ArrowLeft} size='md' edge='start'>
          Back
        </ChipLink>
      )}
      <Chip leftIcon={RefreshCw} variant='primary' onClick={reset}>
        Try again
      </Chip>
    </ErrorShell>
  )
}
