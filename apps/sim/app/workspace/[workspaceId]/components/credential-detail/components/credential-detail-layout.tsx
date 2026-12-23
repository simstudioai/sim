import type { ReactNode } from 'react'
import { cn, pageHeadingClassName } from '@sim/emcn'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'

interface CredentialDetailLayoutProps {
  /** Back link rendered at the start of the fixed action bar. */
  back: ReactNode
  /** Optional controls grouped at the end of the action bar. */
  actions?: ReactNode
  /**
   * Page title, for a view whose subject is the view itself rather than a resource — the same
   * slot `SettingsPanel` fills for a detail sub-view like the Forks "Activity" page. A surface
   * that leads with a resource uses {@link CredentialDetailHeading} instead; the two are
   * alternatives, not a pair.
   */
  title?: ReactNode
  /** Omitted while the record's first load is in flight: the frame renders empty. */
  children?: ReactNode
}

/**
 * Page shell shared by the credential detail surfaces: a fixed action bar
 * (back link + grouped actions) above a scrollable, centered body. Surfaces
 * supply the slots and body sections; all layout chrome lives here so callsites
 * stay free of bespoke styling.
 */
export function CredentialDetailLayout({
  back,
  actions,
  title,
  children,
}: CredentialDetailLayoutProps) {
  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <div className={cn(PAGE_HEADER_BAR, 'justify-between')}>
        {back}
        {actions ? <div className={cn(HEADER_ACTION_CLUSTER, 'gap-0.5')}>{actions}</div> : null}
      </div>
      {/* Resource.Body's `page` layout, inlined: importing Resource pulls its table into every detail page. */}
      <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable] md:px-page-inline'>
        <div className='mx-auto flex w-full max-w-page flex-col gap-8 pb-page-block'>
          {title ? <h1 className={pageHeadingClassName}>{title}</h1> : null}
          {children}
        </div>
      </div>
    </div>
  )
}
