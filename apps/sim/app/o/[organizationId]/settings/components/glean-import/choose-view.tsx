'use client'

import type { ReactNode } from 'react'
import { Chip } from '@sim/emcn'
import type { GleanImport, GleanImportReport } from '@/lib/api/contracts/glean-import'
import { countLabel } from '@/lib/core/utils/count-label'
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
  const shown = sectionsOf(state)
  const open = report.sections.filter(({ section }) => {
    const imported = shown.find((name) => name === section)
    return imported !== undefined && blockedReason(state, imported) === null
  })
  const total = open.reduce((sum, { selected }) => sum + selected, 0)
  /** With nothing ticked there can still be a reason to start: a type whose new items come over. */
  const takesNew = state.keepImporting && open.some(({ mode }) => mode === 'all_except_excluded')

  return (
    <>
      <DestinationCard state={state} report={report} stage='before' />
      <SettingsSection label='Choose what to import' action={account}>
        <ContentList organizationId={organizationId} state={state} report={report} asOf={asOf} />
      </SettingsSection>
      <KeepImporting organizationId={organizationId} state={state} />
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='min-w-0 flex-1 basis-[220px] text-caption text-pretty text-[var(--text-muted)]'>
          {describePrivacy(shown)} Nothing in Glean changes.
        </p>
        <Chip
          variant='primary'
          disabled={!canStart || (total === 0 && !takesNew)}
          onClick={onImport}
        >
          {isStarting
            ? 'Starting...'
            : total > 0
              ? `Import ${countLabel(total, 'item')}`
              : takesNew
                ? 'Import only new items'
                : 'Import'}
        </Chip>
      </div>
    </>
  )
}
