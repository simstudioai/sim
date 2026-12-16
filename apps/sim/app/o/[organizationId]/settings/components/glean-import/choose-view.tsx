'use client'

import type { ReactNode } from 'react'
import { Chip } from '@sim/emcn'
import type { GleanImport, GleanImportReport } from '@/lib/api/contracts/glean-import'
import {
  ContentList,
  DailyImporting,
} from '@/app/o/[organizationId]/settings/components/glean-import/content-list'
import {
  countItems,
  IMPORTED_SECTIONS,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { blockedReason } from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

interface ChooseViewProps {
  organizationId: string
  state: GleanImport
  report: GleanImportReport
  asOf: string
  /** The way out of Glean, beside the list's heading. */
  account: ReactNode
  isStarting: boolean
  canStart: boolean
  onImport: () => void
}

/** What Sim found, to choose from before the first import. */
export function ChooseView({
  organizationId,
  state,
  report,
  asOf,
  account,
  isStarting,
  canStart,
  onImport,
}: ChooseViewProps) {
  const total = report.sections.reduce((sum, { section, selected }) => {
    const imported = IMPORTED_SECTIONS.find((name) => name === section)
    return imported && blockedReason(state, imported) === null ? sum + selected : sum
  }, 0)
  /** With nothing ticked there is still a reason to start: what is new comes over each day. */
  const canImport = total > 0 || state.keepImporting

  return (
    <>
      <SettingsSection label='Choose what to import' action={account}>
        <ContentList organizationId={organizationId} state={state} report={report} asOf={asOf} />
      </SettingsSection>
      <DailyImporting organizationId={organizationId} state={state} disabled={false} />
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='text-[var(--text-muted)] text-caption'>
          Everything you import is private to you. Nothing in Glean changes.
        </p>
        <Chip variant='primary' disabled={!canStart || !canImport} onClick={onImport}>
          {isStarting
            ? 'Starting'
            : total > 0
              ? `Import ${countItems(total)}`
              : state.keepImporting
                ? 'Import only new items'
                : 'Import'}
        </Chip>
      </div>
    </>
  )
}
