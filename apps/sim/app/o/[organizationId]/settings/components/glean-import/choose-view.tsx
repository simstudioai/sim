'use client'

import type { ReactNode } from 'react'
import { Chip } from '@sim/emcn'
import type { GleanImport, GleanImportReport } from '@/lib/api/contracts/glean-import'
import {
  blockedReason,
  ContentList,
  DailyImporting,
} from '@/app/o/[organizationId]/settings/components/glean-import/content-list'
import {
  countItems,
  IMPORTED_SECTIONS,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useIsSavingGleanImportSelection } from '@/hooks/queries/glean-import'

interface ChooseViewProps {
  organizationId: string
  state: GleanImport
  report: GleanImportReport
  asOf: string
  /** The way out of Glean, beside the list's heading. */
  account: ReactNode
  isStarting: boolean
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
  onImport,
}: ChooseViewProps) {
  const isSaving = useIsSavingGleanImportSelection(organizationId)
  const total = report.sections.reduce((sum, { section, selected }) => {
    const imported = IMPORTED_SECTIONS.find((name) => name === section)
    return imported && blockedReason(state, imported) === null ? sum + selected : sum
  }, 0)
  const canImport =
    total > 0 && state.connection === 'connected' && !state.paused && !isSaving && !isStarting

  return (
    <>
      <SettingsSection label='Choose what to import' action={account}>
        <ContentList organizationId={organizationId} state={state} report={report} asOf={asOf} />
      </SettingsSection>
      <DailyImporting organizationId={organizationId} state={state} />
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='text-[var(--text-muted)] text-caption'>
          Everything you import is private to you. Nothing in Glean changes.
        </p>
        <Chip variant='primary' disabled={!canImport} onClick={onImport}>
          {isStarting ? 'Starting' : total > 0 ? `Import ${countItems(total)}` : 'Import'}
        </Chip>
      </div>
    </>
  )
}
