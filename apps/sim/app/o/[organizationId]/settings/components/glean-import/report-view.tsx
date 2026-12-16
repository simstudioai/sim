'use client'

import { Badge, Chip, ChipLink, OverflowText } from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import type {
  GleanImport,
  GleanImportItemsQuery,
  GleanImportReport,
} from '@/lib/api/contracts/glean-import'
import {
  blockedReason,
  ContentList,
  DailyImporting,
} from '@/app/o/[organizationId]/settings/components/glean-import/content-list'
import {
  describeLeftToDo,
  describeOutcome,
  formatDay,
  formatMoment,
  IMPORTED_SECTIONS,
  type ImportedSection,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { isRunGoing, useGleanImportItems } from '@/hooks/queries/glean-import'

const PROBLEMS = [
  { filter: 'failed', count: 'failed', label: 'Failed', variant: 'red' },
  { filter: 'waiting', count: 'waiting', label: 'Waiting', variant: 'amber' },
  { filter: 'skipped', count: 'skipped', label: 'Skipped', variant: 'gray' },
] as const

/** Glean has changed these since, and Sim left the person's own version alone. */
const KEPT = { filter: 'kept_sim_edit', label: 'Kept', variant: 'gray' } as const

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
  const filter: GleanImportItemsQuery['filter'] = problem.filter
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
              {describeOutcome(item, problem.filter === KEPT.filter)}
            </span>
          </div>
          <div className='flex shrink-0 items-center gap-1'>
            {item.sourceUrl && !item.gone && !isOver && (
              <ChipLink href={item.sourceUrl} target='_blank' rel='noreferrer'>
                Open in Glean
              </ChipLink>
            )}
            {problem.filter === 'failed' && item.reason !== 'too_large' && onRetry && (
              <Chip onClick={() => onRetry(item.id)}>Retry</Chip>
            )}
          </div>
        </li>
      ))}
      {list.hasNextPage && (
        <li>
          <Chip onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
            {list.isFetchingNextPage ? 'Loading' : 'Show more'}
          </Chip>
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
  const sum = (key: 'imported' | 'skipped' | 'waiting' | 'failed') =>
    sections.reduce((total, { counts }) => total + counts[key], 0)
  const totals = {
    imported: sum('imported'),
    skipped: sum('skipped'),
    waiting: sum('waiting'),
    failed: sum('failed'),
  }
  const problems = sections.flatMap(({ section, counts }) =>
    /** A type that is blocked whole says why on its own row, not again for every item. */
    PROBLEMS.filter(
      ({ filter, count }) =>
        counts[count] > 0 && !(filter === 'waiting' && blockedReason(state, section) !== null)
    ).map((problem) => ({ section, problem }))
  )
  /** Ticked since the last sync, so nothing has become of them yet. */
  const notSynced = sections.reduce(
    (total, { section, counts }) =>
      blockedReason(state, section) === null ? total + counts.notSynced : total,
    0
  )
  const kept = sections.filter(({ counts }) => counts.keptSimEdit > 0)
  const leftToDo = report.whatsLeft.flatMap(({ action }) => describeLeftToDo(action) ?? [])
  const activity =
    run && isRunGoing(run) && run.status !== 'paused'
      ? run.trigger === 'retry'
        ? 'Trying again'
        : 'Syncing with Glean'
      : null

  return (
    <>
      <div className='flex items-start justify-between gap-3'>
        <div className='flex flex-col gap-1.5 text-sm'>
          <p className='text-[var(--text-body)]'>
            {totals.imported.toLocaleString()} imported
            {totals.skipped > 0 && `, ${totals.skipped.toLocaleString()} skipped`}
            {totals.waiting > 0 && `, ${totals.waiting.toLocaleString()} waiting`}
            {totals.failed > 0 && (
              <>
                {', '}
                <span className='text-[var(--text-error)]'>
                  {totals.failed.toLocaleString()} failed
                </span>
              </>
            )}
          </p>
          <p
            className='flex items-center gap-2 text-[var(--text-muted)] text-caption'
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
          </p>
        </div>
        {account}
      </div>

      <SettingsSection label='Contents'>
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
            onRetry && totals.failed > 1 && <Chip onClick={() => onRetry()}>Retry all failed</Chip>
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

      {!isOver && <DailyImporting organizationId={organizationId} state={state} />}
      <div className='flex flex-col gap-1 text-pretty text-[var(--text-muted)] text-caption'>
        {leftToDo.map((text) => (
          <p key={text}>{text}</p>
        ))}
        {report.availableUntil && (
          <p>
            This report is kept until {formatDay(report.availableUntil)}. What you imported isn't
            affected.
          </p>
        )}
      </div>
    </>
  )
}
