'use client'

import type { ReactNode } from 'react'
import type { GleanImport, GleanImportReport } from '@/lib/api/contracts/glean-import'
import {
  ContentList,
  KeepImporting,
} from '@/app/o/[organizationId]/settings/components/glean-import/content-list'
import { describePrivacy } from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { DestinationCard } from '@/app/o/[organizationId]/settings/components/glean-import/destination-card'
import {
  blockedReason,
  sectionsOf,
} from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

/**
 * What the first import would bring over: the items ticked in the types that can import, and
 * whether a type whose new items come over gives a reason to start with nothing ticked.
 */
export function firstImportChoice(state: GleanImport, report: GleanImportReport) {
  const shown = sectionsOf(state)
  const open = report.sections.filter(({ section }) => {
    const imported = shown.find((name) => name === section)
    return imported !== undefined && blockedReason(state, imported) === null
  })
  return {
    total: open.reduce((sum, { selected }) => sum + selected, 0),
    takesNew: state.keepImporting && open.some(({ mode }) => mode === 'all_except_excluded'),
  }
}

interface ChooseViewProps {
  organizationId: string
  state: GleanImport
  report: GleanImportReport
  asOf: string
  /** The way out of Glean, beside the list's heading. */
  account: ReactNode
}

/** What Sim found, to choose from before the first import. Importing is the header's action. */
export function ChooseView({ organizationId, state, report, asOf, account }: ChooseViewProps) {
  const shown = sectionsOf(state)

  return (
    <>
      <DestinationCard state={state} report={report} stage='before' />
      <SettingsSection label='Choose what to import' action={account}>
        <ContentList organizationId={organizationId} state={state} report={report} asOf={asOf} />
      </SettingsSection>
      <KeepImporting organizationId={organizationId} state={state} report={report} />
      <p className='text-caption text-pretty text-[var(--text-muted)]'>{describePrivacy(shown)}</p>
    </>
  )
}
