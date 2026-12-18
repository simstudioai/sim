'use client'

import type { ReactNode } from 'react'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'

interface SettingsListProps {
  title: string
  /** The line in place of the first row while there are none, such as `No forks yet`. */
  empty: string
  /** Quiet buttons on the title's line that act on the whole list, such as Drop all deleted. */
  actions?: ReactNode
  /** `ActivityRow`s: one that opens its record, or a read-only one holding the record's buttons. */
  children?: ReactNode
}

/**
 * A titled list of records, as Connect lists them: a `Section` of `ActivityRow`s on the page's text
 * edge, each row's hover reaching past it, with no card (decision of 2026-12-18). A setting (a
 * switch, a select, a field) stays in a `SettingsSection`. Settings search reveals the list by its
 * title.
 */
export function SettingsList({ title, empty, actions, children }: SettingsListProps) {
  return (
    <div data-setting-label={title}>
      <PageOverflow>
        <Section label={title} size='default' empty={empty} actions={actions}>
          {children}
        </Section>
      </PageOverflow>
    </div>
  )
}
