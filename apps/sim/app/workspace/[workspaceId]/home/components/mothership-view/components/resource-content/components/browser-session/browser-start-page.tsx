'use client'

import { useSyncExternalStore } from 'react'
import { ActivityRow, sectionItemsClass } from '@sim/emcn'
import { TerminalWindow } from '@sim/emcn/icons'
import { EmptyState } from '@/components/empty-state/empty-state'
import { subscribeDesktopPreferences } from '@/lib/desktop'
import { isTerminalAvailable } from '@/lib/terminal/transport'
import { DesktopRecentlyVisited } from '@/app/o/[organizationId]/home/components/most-visited'
import { useDesktopRecentSites } from '@/hooks/queries/desktop-recent-sites'

interface BrowserStartPageProps {
  /** Loads a site in this tab, as the address field does. */
  onOpenSite: (url: string) => void
  /** Opens a terminal in a tab of its own; absent where the panel's + offers none. */
  onOpenTerminal?: () => void
}

/**
 * A blank tab's page, as the panel's New tab is: one column in the chat's measure that starts a
 * fifth of the way down the tab, with the terminal on its own row and the sites the built-in
 * browser visited last as tiles beneath it. A site replaces this page; a terminal opens beside it.
 * With neither to offer it says what the tab is for.
 */
export function BrowserStartPage({ onOpenSite, onOpenTerminal }: BrowserStartPageProps) {
  const terminalAvailable = useSyncExternalStore(
    subscribeDesktopPreferences,
    isTerminalAvailable,
    () => false
  )
  const { data: sites, isLoading } = useDesktopRecentSites()
  const openTerminal = terminalAvailable ? onOpenTerminal : undefined
  const empty = !openTerminal && !isLoading && !sites?.length
  return (
    <section
      aria-label='New tab'
      className='[container-type:size] absolute inset-0 overflow-auto bg-[var(--bg)]'
    >
      {/* Its rows' and labels' 8px inset puts their ink on the tab titles' and toolbar icons' edge;
          the empty line takes the same inset, so a blank tab never jumps between two layouts. */}
      <div className='mx-auto flex w-full max-w-chat flex-col gap-8 px-2.5 pt-[max(1rem,20cqb)] pb-8'>
        {empty ? (
          <div className='px-2'>
            <EmptyState title='Browse the web' inset='none' />
          </div>
        ) : (
          <>
            {openTerminal && (
              <ul aria-label='Session' className={sectionItemsClass()}>
                <ActivityRow
                  leading={<TerminalWindow />}
                  title='Terminal'
                  detail='Run commands in this session'
                  onOpen={openTerminal}
                />
              </ul>
            )}
            <DesktopRecentlyVisited onOpenSite={onOpenSite} />
          </>
        )}
      </div>
    </section>
  )
}
