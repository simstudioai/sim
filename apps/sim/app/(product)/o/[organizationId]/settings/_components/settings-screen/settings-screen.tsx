'use client'

import type { ReactNode } from 'react'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { ScrollArea } from '@sim/emcn/scroll-area'
import { PageColumn, PageOverflow } from '@sim/emcn-platform/page-column'
import { SettingsBody } from '@/app/(product)/_components/settings-parts/settings-page'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/settings-screen/settings-screen.module.css'

interface SettingsScreenProps {
  title: string
  /** The page's one-line summary under its title, from the Settings navigation metadata. */
  description?: string
  children: ReactNode
}

/**
 * An organization Settings page, framed as a chat is: its location in the sidebar's top row, on the
 * settings column's text edge, and beneath it the only part that scrolls, so the location never
 * moves with the page or its overscroll. The open section renders the page's header in the shared
 * {@link SettingsBody}.
 */
export function SettingsScreen({ title, description, children }: SettingsScreenProps) {
  return (
    <div className={styles.screen}>
      <header className={styles.bar} data-desktop-drag=''>
        <PageColumn>
          <div className={styles.column}>
            <PageOverflow>
              <Breadcrumbs
                label='Settings location'
                items={[
                  { id: 'settings', label: 'Settings' },
                  { id: 'page', label: title },
                ]}
              />
            </PageOverflow>
          </div>
        </PageColumn>
      </header>
      <ScrollArea label={title}>
        <PageColumn>
          <main className={styles.content}>
            <SettingsBody title={title} description={description} headingLevel='h1'>
              {children}
            </SettingsBody>
          </main>
        </PageColumn>
      </ScrollArea>
    </div>
  )
}
