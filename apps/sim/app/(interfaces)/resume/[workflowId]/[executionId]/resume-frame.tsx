import type { ReactNode } from 'react'
import { cn, focusRingOutsetClass, titleLinkClass } from '@sim/emcn'
import { SIM_SUPPORT_EMAIL } from '@sim/utils/site'
import { PublicPageHeader, PublicPageLogo } from '@/components/public-page'
import { LoadingStatus } from '@/components/ui'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'

interface ResumeFrameProps {
  children: ReactNode
}

/** The public page frame around a paused execution: the logo bar, the page and a support line. */
export function ResumeFrame({ children }: ResumeFrameProps) {
  return (
    <div className='light desktop-title-bar-page flex min-h-dvh flex-col bg-[var(--bg)] text-[var(--text-primary)]'>
      <DesktopTitleBarLane />
      <PublicPageHeader>
        <PublicPageLogo />
      </PublicPageHeader>
      <main className='flex flex-1 flex-col'>{children}</main>
      <footer className='pb-8 text-center text-caption text-[var(--text-muted)]'>
        {/* Muted like the auth pages' support link, which this page's footer mirrors. */}
        <a
          href={`mailto:${SIM_SUPPORT_EMAIL}`}
          className={cn(
            titleLinkClass,
            'rounded-sm transition-colors hover-hover:text-[var(--text-primary)]',
            focusRingOutsetClass
          )}
        >
          Contact support
        </a>
      </footer>
    </div>
  )
}

interface ResumeLoadingProps {
  /** What loads, for screen readers. */
  children: string
}

/**
 * A paused execution while it loads: the bare spinner a deployed chat shows, so neither the page's
 * own frame nor the sign-in frame of a failure flashes first.
 */
export function ResumeLoading({ children }: ResumeLoadingProps) {
  return (
    <div className='light desktop-title-bar-page flex min-h-dvh flex-col bg-[var(--bg)]'>
      <DesktopTitleBarLane />
      <LoadingStatus>{children}</LoadingStatus>
    </div>
  )
}
