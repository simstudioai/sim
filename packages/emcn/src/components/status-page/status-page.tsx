import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'
import { pageHeadingClassName } from '../page-heading/page-heading'

const PAGE_CONTENT_WIDTH = 'mx-auto w-full max-w-[1728px]'
const PAGE_GUTTER = 'px-10 max-md:px-7 max-lg:px-8 max-xl:px-9'

interface StatusPageContentProps {
  title: string
  description: string
  children: ReactNode
  titleId?: string
  detail?: ReactNode
}

/**
 * Shared content for browser errors outside the app shell. Same heading, muted line and action
 * rhythm as the workspace's `ErrorShell`, so a 404 reads the same with or without the sidebar.
 */
export function StatusPageContent({
  title,
  description,
  children,
  titleId,
  detail,
}: StatusPageContentProps) {
  return (
    <div className='flex w-full max-w-md flex-col items-center gap-3 text-center'>
      <div className='flex flex-col items-center gap-0.5'>
        <h1 id={titleId} className={pageHeadingClassName}>
          {title}
        </h1>
        <p className='text-sm text-[var(--text-muted)]'>{description}</p>
      </div>
      <div className='flex w-full flex-wrap items-center justify-center gap-2 pt-1'>{children}</div>
      {detail}
    </div>
  )
}

export interface LogoPageProps {
  logo: ReactNode
  children: ReactNode
  titleBar?: ReactNode
  center?: boolean
  footer?: ReactNode
  theme?: 'light' | 'inherit'
  className?: string
}

/** Logo-only frame shared by web status pages and bundled desktop pages. */
export function LogoPage({
  logo,
  children,
  titleBar,
  center = false,
  footer,
  theme = 'inherit',
  className,
}: LogoPageProps) {
  return (
    <div
      className={cn(
        'relative flex min-h-screen flex-col bg-[var(--bg)] text-[var(--text-primary)]',
        theme === 'light' && 'light',
        className
      )}
    >
      {titleBar}
      <header>
        <nav className={cn('flex items-center py-4', PAGE_CONTENT_WIDTH, PAGE_GUTTER)}>{logo}</nav>
      </header>
      <main
        className={cn('flex flex-1 flex-col', center && 'items-center justify-center px-4 pb-16')}
      >
        {children}
      </main>
      {footer}
    </div>
  )
}
