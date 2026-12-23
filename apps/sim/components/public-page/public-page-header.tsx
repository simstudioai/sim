import type { ReactNode } from 'react'
import { OverflowText, SimWordmark } from '@sim/emcn'
import { SITE_URL } from '@/lib/core/utils/urls'

interface PublicPageLogoProps {
  /** `brand-muted` for the "made with Sim" mark that trails a deployer's own branding. */
  tone?: 'body' | 'brand-muted'
}

/** The Sim wordmark, linking to the public website in a new tab. */
export function PublicPageLogo({ tone = 'body' }: PublicPageLogoProps) {
  return (
    <a
      href={SITE_URL}
      target='_blank'
      rel='noopener noreferrer'
      aria-label='Sim home'
      className='flex shrink-0 items-center'
    >
      <SimWordmark tone={tone} />
    </a>
  )
}

interface PublicPageTitleProps {
  title: string
  /** One muted line under the title, such as whose file this is. */
  caption?: string | null
  /** A deployer's own logo, drawn before the title. */
  image?: ReactNode
}

/** The page's name, after the logo: one line of body ink over an optional muted caption. */
export function PublicPageTitle({ title, caption, image }: PublicPageTitleProps) {
  return (
    <div className='flex min-w-0 items-center gap-3'>
      {image}
      <div className='flex min-w-0 flex-col'>
        <h1 className='min-w-0 text-sm text-[var(--text-primary)]'>
          <OverflowText label={title} />
        </h1>
        {caption ? (
          <span className='truncate text-caption text-[var(--text-muted)]'>{caption}</span>
        ) : null}
      </div>
    </div>
  )
}

interface PublicPageHeaderProps {
  /** The bar's start: a {@link PublicPageLogo} and/or a {@link PublicPageTitle}. */
  children: ReactNode
  /** The open item's own controls (page, zoom). Beside the actions, or a line of their own on a phone. */
  controls?: ReactNode
  /** At most one primary action, plus quiet ones. */
  actions?: ReactNode
  /** A second line under the bar, for controls that need the full width. */
  below?: ReactNode
}

/**
 * The one header of every page outside the app shell: the public chat, a shared file and the
 * meeting window. A 52px bar with the logo and title at the start and the actions at the end.
 */
export function PublicPageHeader({ children, controls, actions, below }: PublicPageHeaderProps) {
  return (
    <header className='z-10 flex shrink-0 flex-col border-b border-[var(--border)] bg-[var(--bg)]'>
      <div className='flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2'>
        <div className='flex min-w-0 flex-1 items-center gap-3'>{children}</div>
        {controls ? (
          <div className='flex max-w-full shrink-0 flex-wrap items-center gap-1 max-sm:order-1 max-sm:w-full'>
            {controls}
          </div>
        ) : null}
        {actions ? <div className='flex shrink-0 items-center gap-2'>{actions}</div> : null}
      </div>
      {below ? <div className='px-4 pb-3'>{below}</div> : null}
    </header>
  )
}
