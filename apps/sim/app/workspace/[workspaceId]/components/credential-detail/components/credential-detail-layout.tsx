import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'
import {
  SETTINGS_COLUMN_CLASS,
  SETTINGS_FRAME_ATTRIBUTE,
} from '@/components/settings/settings-frame'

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
  /**
   * A settings record (a secret): the 700px settings column, with its sections in bordered
   * cards, so it matches the settings list it opened from.
   */
  settings?: boolean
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
  settings = false,
  children,
}: CredentialDetailLayoutProps) {
  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <div className={cn(PAGE_HEADER_BAR, 'justify-between')}>
        {back}
        {actions ? <div className={cn(HEADER_ACTION_CLUSTER, 'gap-0.5')}>{actions}</div> : null}
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable_both-edges] md:px-page-inline'>
        <div
          className={
            settings
              ? SETTINGS_COLUMN_CLASS
              : 'mx-auto flex w-full max-w-page flex-col gap-8 pb-page-block'
          }
          {...(settings ? SETTINGS_FRAME_ATTRIBUTE : {})}
        >
          {/* Same element, class and column position the settings shell gives its page title. */}
          {title ? (
            <h1 className='text-lg font-medium text-[var(--text-primary)]'>{title}</h1>
          ) : null}
          {children}
        </div>
      </div>
    </div>
  )
}
