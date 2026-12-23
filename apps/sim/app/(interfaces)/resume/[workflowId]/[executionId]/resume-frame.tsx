import type { ReactNode } from 'react'
import { SIM_SUPPORT_EMAIL } from '@sim/utils/site'
import { PublicPageHeader, PublicPageLogo } from '@/components/public-page'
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
      <footer className='pb-8 text-center text-caption leading-relaxed text-[var(--text-muted)]'>
        <a
          href={`mailto:${SIM_SUPPORT_EMAIL}`}
          className='text-[var(--text-muted)] underline-offset-4 transition-colors hover-hover:text-[var(--text-primary)] hover-hover:underline'
        >
          Contact support
        </a>
      </footer>
    </div>
  )
}
