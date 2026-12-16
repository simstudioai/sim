'use client'

import { useState } from 'react'
import { Chip, ChipLink, Label } from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import type { GleanOrganizationImport } from '@/lib/api/contracts/glean-import'
import { formatMoment } from '@/lib/core/utils/date-display'
import { organizationRoutes } from '@/lib/navigation/paths'
import { AddLinksModal } from '@/app/o/[organizationId]/settings/components/glean-import/add-links-modal'
import { LinkResultsModal } from '@/app/o/[organizationId]/settings/components/glean-import/link-results-modal'
import { RefreshFailed } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import {
  BLOCKED_TEXT,
  countLinks,
  describeOutcomes,
  RUN_ERROR_TEXT,
} from '@/app/o/[organizationId]/settings/components/glean-import/organization-copy'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useGleanOrganizationImport,
  useStartGleanOrganizationListing,
} from '@/hooks/queries/glean-import'

interface OrganizationContentProps {
  organizationId: string
  /** Where an admin signs in to their own Glean. */
  onOpenOwnImport: () => void
}

/** What belongs to everyone, which only an admin brings. One row for each type. */
export function OrganizationContent({ organizationId, onOpenOwnImport }: OrganizationContentProps) {
  const query = useGleanOrganizationImport(organizationId)
  return (
    <>
      <RefreshFailed queries={[query]} />
      <SettingsSection label='For the whole organization'>
        {query.data ? (
          <ul className='rounded-lg border border-[var(--border)]'>
            <GoLinksRow
              organizationId={organizationId}
              state={query.data}
              onOpenOwnImport={onOpenOwnImport}
            />
          </ul>
        ) : query.isError ? (
          <SettingsQueryErrorState
            variant='inline'
            error={query.error}
            fallback="Couldn't load what your organization can bring"
            isRetrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <SettingsEmptyState variant='inline'>Loading</SettingsEmptyState>
        )}
      </SettingsSection>
    </>
  )
}

interface GoLinksRowProps extends OrganizationContentProps {
  state: GleanOrganizationImport
}

function GoLinksRow({ organizationId, state, onOpenOwnImport }: GoLinksRowProps) {
  const { blocked, run, last } = state
  const look = useStartGleanOrganizationListing(organizationId)
  const [dialog, setDialog] = useState<'add' | 'results' | null>(null)
  const adding = run?.action === 'import' ? run : null

  const detail = () => {
    if (adding) {
      const progress = `${adding.done.toLocaleString()} of ${adding.total.toLocaleString()}`
      return adding.status === 'paused'
        ? `Stopped at ${progress}. It carries on when importing is turned on again.`
        : `Adding ${progress}. You can leave this page, and Sim keeps going.`
    }
    if (blocked) return BLOCKED_TEXT[blocked]
    if (!last) {
      return "Bring your company's go links into Sim for everyone. You choose which before anything is added."
    }
    const who = last.startedBy?.name ?? 'An admin'
    const when = last.completedAt ? ` ${formatMoment(last.completedAt)}` : ''
    const brought = last.outcomes.find(({ outcome }) => outcome === 'brought')?.count ?? 0
    return last.error
      ? `${who}'s import stopped${when}. ${RUN_ERROR_TEXT[last.error]} Look again to bring the rest.`
      : `${who} brought in ${countLinks(brought)}${when}.`
  }

  const control = () => {
    if (adding && adding.status !== 'paused') {
      return (
        <span className='flex items-center gap-2 text-[var(--text-muted)] text-small' role='status'>
          <Loader animate className='size-[12px]' />
          Adding links
        </span>
      )
    }
    if (blocked === 'not_signed_in' || blocked === 'needs_reauth') {
      return <Chip onClick={onOpenOwnImport}>Go to My import</Chip>
    }
    return (
      <Chip
        disabled={blocked !== null || adding !== null}
        onClick={() => {
          look.mutate()
          setDialog('add')
        }}
      >
        {last ? 'Look again' : 'Look for links'}
      </Chip>
    )
  }

  return (
    <li className='flex flex-col gap-3 border-[var(--border)] border-b px-3 py-3 last:border-b-0'>
      <div className='flex items-center justify-between gap-4'>
        <div className='flex min-w-0 flex-col gap-1'>
          <Label>Go links</Label>
          <p className='text-pretty text-[var(--text-muted)] text-caption'>{detail()}</p>
        </div>
        <div className='shrink-0'>{control()}</div>
      </div>
      {last && !adding && last.outcomes.length > 0 && (
        <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-[var(--border)] border-t pt-3'>
          <p className='text-[var(--text-body)] text-caption'>{describeOutcomes(last.outcomes)}</p>
          <div className='flex items-center gap-1'>
            <Chip onClick={() => setDialog('results')}>See each link</Chip>
            {blocked !== 'links_off' && (
              <ChipLink href={organizationRoutes(organizationId).simLinks}>Open Links</ChipLink>
            )}
          </div>
        </div>
      )}
      {dialog === 'add' && (
        <AddLinksModal
          organizationId={organizationId}
          state={state}
          look={look}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'results' && last && (
        <LinkResultsModal
          organizationId={organizationId}
          runId={last.id}
          onClose={() => setDialog(null)}
        />
      )}
    </li>
  )
}
