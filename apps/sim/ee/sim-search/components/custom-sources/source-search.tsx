'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal, ChipInput, OverflowText, toast } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import type { CustomSearchState, CustomSearchTrial } from '@/lib/api/contracts/custom-search-setup'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { SearchSetupModal } from '@/ee/sim-search/components/custom-sources/search-setup-modal'
import {
  useCustomSourceSearch,
  useRemoveCustomSourceSearch,
  useTryCustomSourceSearch,
} from '@/ee/sim-search/hooks/custom-sources'

const LIST_FORMAT = new Intl.ListFormat('en', { type: 'conjunction' })

const BROKEN_REASONS = {
  input_rejected: 'The server no longer accepts how Search calls it.',
  result_fields_missing: 'The server’s results changed, so Search can no longer read them.',
  tool_unavailable: 'A tool it uses is turned off or no longer on the server.',
} as const satisfies Record<NonNullable<CustomSearchState['brokenReason']>, string>

interface CustomSourceSearchProps {
  source: { sourceId: string; name: string }
  /** Why Search cannot be set up yet, or null. */
  blockedReason: string | null
}

/** Whether Search can use this source, and where an admin sets that up, tries it or stops it. */
export function CustomSourceSearch({ source, blockedReason }: CustomSourceSearchProps) {
  const { organization } = useOrganizationContext()
  const query = useCustomSourceSearch(organization.id, source.sourceId)
  const remove = useRemoveCustomSourceSearch(organization.id, source.sourceId)
  const [dialog, setDialog] = useState<'edit' | 'remove' | null>(null)
  const search = query.data
  if (!search)
    return (
      <SettingsSection label='Search'>
        {query.error ? (
          <SettingsQueryErrorState
            error={query.error}
            fallback='Could not load Search'
            isRetrying={query.isFetching}
            onRetry={() => void query.refetch()}
            variant='inline'
          />
        ) : (
          <SettingsEmptyState variant='inline'>Loading Search</SettingsEmptyState>
        )}
      </SettingsSection>
    )

  const { state, brokenReason } = search
  const names = search.setup?.recordTypes.map((type) => type.name) ?? []
  return (
    <SettingsSection label='Search'>
      <div className='flex flex-col gap-4'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <p className='text-sm text-[var(--text-body)]'>
            {state === 'none'
              ? 'Not set up'
              : state === 'broken' && brokenReason
                ? `Needs fixing. ${BROKEN_REASONS[brokenReason]}`
                : `Finds ${LIST_FORMAT.format(names)}`}
          </p>
          <div className='flex shrink-0 items-center gap-2'>
            {state !== 'working' && (
              <Chip disabled={blockedReason !== null} onClick={() => setDialog('edit')}>
                {state === 'broken' ? 'Fix search' : 'Set up search'}
              </Chip>
            )}
            {state !== 'none' && (
              <RowActionsMenu
                label='Search actions'
                actions={[
                  {
                    label: 'Edit details',
                    disabled: blockedReason !== null,
                    onSelect: () => setDialog('edit'),
                  },
                  { label: 'Remove from Search', onSelect: () => setDialog('remove') },
                ]}
              />
            )}
          </div>
        </div>
        {blockedReason && <p className='text-caption text-[var(--text-muted)]'>{blockedReason}</p>}
        {state !== 'none' && !blockedReason && (
          <TrySearch organizationId={organization.id} sourceId={source.sourceId} />
        )}
      </div>
      {dialog === 'edit' && (
        <SearchSetupModal
          organizationId={organization.id}
          sourceId={source.sourceId}
          search={search}
          onClose={() => setDialog(null)}
        />
      )}
      <ChipConfirmModal
        open={dialog === 'remove'}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setDialog(null)
        }}
        title={`Remove ${source.name} from Search?`}
        text='Search stops finding anything in this source. To add it again, set up Search again.'
        confirm={{
          label: 'Remove',
          variant: 'destructive',
          pending: remove.isPending,
          onClick: () =>
            remove.mutate(search.revision, {
              onSuccess: () => setDialog(null),
              onError: (error) => toast.error(error.message),
            }),
        }}
      />
    </SettingsSection>
  )
}

interface TrySearchProps {
  organizationId: string
  sourceId: string
}

/** Runs the saved setup on the admin's own account and shows what each record type found. */
function TrySearch({ organizationId, sourceId }: TrySearchProps) {
  const attempt = useTryCustomSourceSearch(organizationId, sourceId)
  const [words, setWords] = useState('')
  const run = () => {
    if (words.trim() && !attempt.isPending) attempt.mutate({ queries: [words.trim()] })
  }
  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center gap-2'>
        <ChipInput
          icon={Search}
          value={words}
          maxLength={200}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) run()
          }}
          placeholder='Try a search'
          aria-label='Try a search'
          className='flex-1'
        />
        <Chip disabled={!words.trim() || attempt.isPending} onClick={run}>
          {attempt.isPending ? 'Searching' : 'Try'}
        </Chip>
      </div>
      <div role='status' className='flex flex-col gap-3'>
        {attempt.error && (
          <p className='text-sm text-[var(--text-error)]'>{attempt.error.message}</p>
        )}
        {attempt.data?.recordTypes.map((type) => (
          <TriedRecordType key={type.name} type={type} />
        ))}
      </div>
    </div>
  )
}

interface TriedRecordTypeProps {
  type: CustomSearchTrial['recordTypes'][number]
}

function TriedRecordType({ type }: TriedRecordTypeProps) {
  const found = new Map(
    type.searches.flatMap((search) => search.samples).map((sample) => [sample.url, sample])
  )
  const checks = [...type.searches, ...(type.list ? [type.list] : []), type.read]
  const problem =
    checks.find((check) => check.status === 'failed') ??
    checks.find((check) => check.status === 'unconfirmed')
  return (
    <div className='flex flex-col gap-1.5'>
      <span className='text-caption text-[var(--text-muted)]'>{type.name}</span>
      {[...found.values()].map((sample) => (
        <a
          key={sample.url}
          href={sample.url}
          target='_blank'
          rel='noopener noreferrer'
          className='min-w-0 text-sm text-[var(--text-body)] hover:underline'
        >
          <OverflowText label={sample.title} focusTarget='nearest-interactive' />
        </a>
      ))}
      {problem ? (
        <p className='text-sm text-[var(--text-error)]'>{problem.message}</p>
      ) : (
        found.size === 0 && <p className='text-sm text-[var(--text-muted)]'>No results found</p>
      )}
    </div>
  )
}
