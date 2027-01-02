'use client'

import { useState } from 'react'
import { Chip, ChipLink, Spinner } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { readableData } from '@/lib/api/client/errors'
import type { GleanOrganizationImport } from '@/lib/api/contracts/glean-import'
import { organizationRoutes } from '@/lib/navigation/paths'
import { AddLinksModal } from '@/app/o/[organizationId]/settings/components/glean-import/add-links-modal'
import { LinkResultsModal } from '@/app/o/[organizationId]/settings/components/glean-import/link-results-modal'
import {
  BLOCKED_TEXT,
  describeLast,
  describeLastRun,
  describeOutcomes,
} from '@/app/o/[organizationId]/settings/components/glean-import/organization-copy'
import {
  type useGleanOrganizationImport,
  useStartGleanOrganizationRun,
} from '@/hooks/queries/glean-import'

interface OrganizationContentProps {
  organizationId: string
  query: ReturnType<typeof useGleanOrganizationImport>
  /** Where an admin signs in to their own Glean. */
  onOpenOwnImport: () => void
}

/** What belongs to everyone, which only an admin brings. One row for each type. */
export function OrganizationContent({
  organizationId,
  query,
  onOpenOwnImport,
}: OrganizationContentProps) {
  const state = readableData(query)
  return (
    <SettingsSection label='For the whole organization'>
      {state ? (
        <GoLinksRow
          organizationId={organizationId}
          state={state}
          onOpenOwnImport={onOpenOwnImport}
        />
      ) : query.isError ? (
        <QueryLoadError query={query} fallback="Couldn't load go links" />
      ) : null}
    </SettingsSection>
  )
}

interface GoLinksRowProps extends Omit<OrganizationContentProps, 'query'> {
  state: GleanOrganizationImport
}

function GoLinksRow({ organizationId, state, onOpenOwnImport }: GoLinksRowProps) {
  const { blocked, run, lastImport: last } = state
  const look = useStartGleanOrganizationRun(organizationId)
  const [isAddOpen, setIsAddOpen] = useState(false)
  /** Which import's, since another admin can finish one while these are read. */
  const [resultsOf, setResultsOf] = useState<string | null>(null)
  const adding = run?.action === 'import' ? run : null

  const detail = () => {
    if (adding) {
      const progress = `${formatCount(adding.done)} of ${formatCount(adding.total)}`
      return adding.status === 'paused'
        ? `Stopped at ${progress}. Resumes when importing is turned back on`
        : `${adding.total > 0 ? `Adding ${progress}` : 'Starting'}. Importing continues if you leave this page`
    }
    if (blocked) return BLOCKED_TEXT[blocked]
    return last ? describeLast(last) : undefined
  }

  const control = () => {
    if (adding && adding.status !== 'paused') {
      return (
        <span
          className='flex items-center gap-2 text-caption text-[var(--text-muted)]'
          role='status'
        >
          <Spinner />
          Adding links…
        </span>
      )
    }
    if (blocked === 'not_signed_in' || blocked === 'needs_reauth') {
      return (
        <Chip variant='border-shadow' onClick={onOpenOwnImport}>
          Go to My import
        </Chip>
      )
    }
    return (
      <Chip
        variant='border-shadow'
        disabled={blocked !== null || adding !== null}
        disabledReason={blocked ? BLOCKED_TEXT[blocked] : 'Import is paused'}
        onClick={() => {
          look.mutate({ action: 'preview' })
          setIsAddOpen(true)
        }}
      >
        {last ? 'Look again' : 'Look for links'}
      </Chip>
    )
  }

  return (
    <div className='flex flex-col gap-3'>
      <SettingsRow label='Go links' description={detail()}>
        {control()}
      </SettingsRow>
      {last && !adding && (last.outcomes.length > 0 || last.done < last.total) && (
        <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2'>
          <p className='text-caption text-pretty text-[var(--text-primary)]'>
            {/* Otherwise the row above says it. */}
            {blocked && `${describeLastRun(last)}. `}
            {describeOutcomes(last)}
          </p>
          <div className='flex items-center gap-1'>
            {last.outcomes.length > 0 && (
              <Chip onClick={() => setResultsOf(last.id)}>View results</Chip>
            )}
            {/* With imports off, the state does not say whether Sim Links is off too. */}
            {blocked !== 'links_off' && blocked !== 'imports_off' && (
              <ChipLink href={organizationRoutes(organizationId).simLinks}>Open Links</ChipLink>
            )}
          </div>
        </div>
      )}
      {isAddOpen && (
        <AddLinksModal
          organizationId={organizationId}
          state={state}
          look={look}
          onClose={() => setIsAddOpen(false)}
        />
      )}
      {resultsOf && (
        <LinkResultsModal
          organizationId={organizationId}
          runId={resultsOf}
          onClose={() => setResultsOf(null)}
        />
      )}
    </div>
  )
}
