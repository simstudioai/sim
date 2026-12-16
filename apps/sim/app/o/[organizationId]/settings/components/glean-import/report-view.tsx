'use client'

import { Badge, Chip, ChipLink, OverflowText } from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import type {
  GleanImport,
  GleanImportItem,
  GleanImportReport,
} from '@/lib/api/contracts/glean-import'
import { formatDay, formatMoment } from '@/lib/core/utils/date-display'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'
import {
  ContentList,
  DailyImporting,
} from '@/app/o/[organizationId]/settings/components/glean-import/content-list'
import {
  describeOutcome,
  IMPORTED_SECTIONS,
  type ImportedSection,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { blockedReason } from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { isRunGoing, useGleanImportItems } from '@/hooks/queries/glean-import'

const PROBLEMS = [
  { filter: 'failed', label: 'Failed', variant: 'red' },
  { filter: 'waiting', label: 'Waiting', variant: 'amber' },
  { filter: 'skipped', label: 'Skipped', variant: 'gray' },
] as const

/** Glean has changed these since, and Sim left the person's own version alone. */
const KEPT = { filter: 'kept_sim_edit', label: 'Kept', variant: 'gray' } as const

/** Only what another run would take up again: still ticked, still in Glean, and not too large. */
function canRetry({ reason, selected, gone }: GleanImportItem): boolean {
  return selected && !gone && reason !== 'too_large'
}

interface ProblemItemsProps {
  organizationId: string
  section: ImportedSection
  problem: (typeof PROBLEMS)[number] | typeof KEPT
  asOf: string
  /** Glean has shut off, so nothing in it can be opened. */
  isOver: boolean
  /** Null where trying again cannot work now. */
  onRetry: ((id: string) => void) | null
}

/** The items of one type that share an outcome, each with its reason. */
function ProblemItems({
  organizationId,
  section,
  problem,
  asOf,
  isOver,
  onRetry,
}: ProblemItemsProps) {
  const { filter } = problem
  const list = useGleanImportItems(organizationId, { section, filter, asOf })
  const items = list.data?.pages.flatMap((page) => page.items)
  if (!items) {
    return (
      <li>
        {list.isError ? (
          <SettingsQueryErrorState
            variant='inline'
            error={list.error}
            fallback="Couldn't load these items"
            isRetrying={list.isFetching}
            onRetry={() => void list.refetch()}
          />
        ) : (
          <SettingsEmptyState variant='inline'>Loading</SettingsEmptyState>
        )}
      </li>
    )
  }
  return (
    <>
      {items.map((item) => (
        <li key={item.id} className='flex items-start gap-3 py-1.5 text-sm'>
          <Badge variant={problem.variant} size='sm' className='mt-0.5 w-[58px] justify-center'>
            {problem.label}
          </Badge>
          <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
            <OverflowText label={item.title || 'Untitled'} className='text-[var(--text-body)]' />
            <span className='text-pretty text-[var(--text-muted)] text-caption'>
              {describeOutcome(item, filter === KEPT.filter)}
            </span>
          </div>
          <div className='flex shrink-0 items-center gap-1'>
            {item.sourceUrl && isSafeHttpUrl(item.sourceUrl) && !item.gone && !isOver && (
              <ChipLink href={item.sourceUrl} target='_blank' rel='noreferrer'>
                Open in Glean
              </ChipLink>
            )}
            {filter === 'failed' && canRetry(item) && onRetry && (
              <Chip onClick={() => onRetry(item.id)}>Retry</Chip>
            )}
          </div>
        </li>
      ))}
      {list.isError && !list.isFetchNextPageError && (
        <li>
          <SettingsQueryErrorState
            variant='inline'
            error={list.error}
            fallback="Couldn't refresh these items"
            isRetrying={list.isFetching}
            onRetry={() => void list.refetch()}
          />
        </li>
      )}
      {(list.hasNextPage || list.isFetchNextPageError) && (
        <li>
          <SettingsListPagination {...list} fallback="Couldn't load more items" />
        </li>
      )}
    </>
  )
}

interface ReportViewProps {
  organizationId: string
  state: GleanImport
  report: GleanImportReport
  asOf: string
  isOver: boolean
  account: React.ReactNode
  onRetry: ((ids?: string[]) => void) | null
}

/** What came over, what didn't and why, and what is left for the person to do. */
export function ReportView({
  organizationId,
  state,
  report,
  asOf,
  isOver,
  account,
  onRetry,
}: ReportViewProps) {
  const { latestRun: run } = state
  const sections = IMPORTED_SECTIONS.flatMap((section) => {
    const counts = report.sections.find((row) => row.section === section)
    return counts && counts.selected + counts.imported > 0 ? [{ section, counts }] : []
  })
  const retryable = sections.reduce((total, { counts }) => total + counts.retryable, 0)
  const problems = sections.flatMap(({ section, counts }) =>
    /** A type that is blocked whole says why on its own row, not again for every item. */
    PROBLEMS.filter(
      ({ filter }) =>
        counts[filter] > 0 && !(filter === 'waiting' && blockedReason(state, section) !== null)
    ).map((problem) => ({ section, problem }))
  )
  /** Ticked since the last sync, so nothing has become of them yet. */
  const notSynced = sections.reduce(
    (total, { section, counts }) =>
      blockedReason(state, section) === null ? total + counts.notSynced : total,
    0
  )
  const kept = sections.filter(({ counts }) => counts.keptSimEdit > 0)
  const activity =
    run && isRunGoing(run) && run.status !== 'paused'
      ? run.trigger === 'retry'
        ? 'Trying again'
        : 'Syncing with Glean'
      : null

  return (
    <>
      <SettingsSection
        label='Contents'
        action={
          <span
            className='flex items-center gap-2 text-[var(--text-muted)] text-small'
            role='status'
          >
            {activity ? (
              <>
                <Loader animate className='size-[12px]' />
                {activity}
              </>
            ) : (
              report.lastRunCompletedAt && `Last synced ${formatMoment(report.lastRunCompletedAt)}`
            )}
          </span>
        }
      >
        <div className='flex flex-col gap-2'>
          <ContentList
            organizationId={organizationId}
            state={state}
            report={report}
            asOf={asOf}
            isReadOnly={isOver}
          />
          {notSynced > 0 && !activity && !isOver && (
            <p className='text-pretty text-[var(--text-body)] text-caption' role='status'>
              {notSynced === 1
                ? "1 selected item hasn't come over yet. Sync to bring it in."
                : `${notSynced.toLocaleString()} selected items haven't come over yet. Sync to bring them in.`}
            </p>
          )}
        </div>
      </SettingsSection>

      {kept.length > 0 && (
        <SettingsSection label='Kept as you changed it'>
          <ul className='flex flex-col'>
            {kept.map(({ section }) => (
              <ProblemItems
                key={section}
                organizationId={organizationId}
                section={section}
                problem={KEPT}
                asOf={asOf}
                isOver={isOver}
                onRetry={null}
              />
            ))}
          </ul>
        </SettingsSection>
      )}

      {problems.length > 0 && (
        <SettingsSection
          label="Didn't come over"
          action={
            onRetry && retryable > 1 && <Chip onClick={() => onRetry()}>Retry all failed</Chip>
          }
        >
          <ul className='flex flex-col'>
            {problems.map(({ section, problem }) => (
              <ProblemItems
                key={`${section}-${problem.filter}`}
                organizationId={organizationId}
                section={section}
                problem={problem}
                asOf={asOf}
                isOver={isOver}
                onRetry={onRetry && ((id) => onRetry([id]))}
              />
            ))}
          </ul>
        </SettingsSection>
      )}

      {!isOver && (
        <DailyImporting organizationId={organizationId} state={state} disabled={!state.available} />
      )}
      <div className='flex items-start justify-between gap-4'>
        <div className='flex flex-col gap-1 text-pretty text-[var(--text-muted)] text-caption'>
          {report.whatsLeft.some(({ action }) => action === 'share_again') && (
            <p>Share again anything others need. Everything you imported is private to you.</p>
          )}
          {report.availableUntil && (
            <p>
              This report is kept until {formatDay(report.availableUntil)}. What you imported isn't
              affected.
            </p>
          )}
        </div>
        {account}
      </div>
    </>
  )
}
