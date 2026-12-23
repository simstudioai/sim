'use client'

import type { ReactNode } from 'react'
import { Badge, Chip, OverflowText, Spinner } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import type { GleanImport, GleanImportReport } from '@/lib/api/contracts/glean-import'
import { formatMoment } from '@/lib/core/utils/date-display'
import { AgentSteps } from '@/app/o/[organizationId]/settings/components/glean-import/agent-steps'
import {
  ContentList,
  KeepImporting,
} from '@/app/o/[organizationId]/settings/components/glean-import/content-list'
import {
  describeOutcome,
  describePrivacy,
  END_UNSURE,
  type ImportedSection,
  ITEMS_MISSING,
  MESSAGES_MISSING,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { DestinationCard } from '@/app/o/[organizationId]/settings/components/glean-import/destination-card'
import { GleanSourceLink } from '@/app/o/[organizationId]/settings/components/glean-import/glean-source-link'
import { LoadFailed } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import {
  blockedReason,
  sectionsOf,
} from '@/app/o/[organizationId]/settings/components/glean-import/screen'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { isRunGoing, useGleanImportItems } from '@/hooks/queries/glean-import'

const PROBLEMS = [
  { filter: 'failed', label: 'Failed', variant: 'red' },
  { filter: 'waiting', label: 'Waiting', variant: 'amber' },
  { filter: 'skipped', label: 'Skipped', variant: 'gray' },
] as const

/** Glean has changed these since, and Sim left the person's own version alone. */
const KEPT = {
  filter: 'kept_sim_edit',
  label: 'Kept',
  variant: 'gray',
  heading: 'Your version was kept',
} as const

/** It came over, and Glean shows a later change than what it gave. */
const UNSURE = {
  filter: 'end_unsure',
  label: 'Check',
  variant: 'amber',
  heading: 'May be missing the end',
  reason: END_UNSURE,
} as const

/** It came over without its opening question, or Glean does not show it as finished. */
const UNFINISHED = {
  filter: 'messages_missing',
  label: 'Check',
  variant: 'amber',
  heading: 'May be missing messages',
  reason: MESSAGES_MISSING,
} as const

/** It came over, and Glean counts more in it than it gave. */
const PARTIAL = {
  filter: 'items_missing',
  label: 'Check',
  variant: 'amber',
  heading: 'Missing some items',
  reason: ITEMS_MISSING,
} as const

interface ProblemItemsProps {
  organizationId: string
  section: ImportedSection
  problem:
    (typeof PROBLEMS)[number] | typeof KEPT | typeof UNSURE | typeof UNFINISHED | typeof PARTIAL
  asOf: string
  /** Null where trying again makes no sense. */
  onRetry: ((id: string) => void) | null
  /** False for a moment, while a choice is saved or a run starts. */
  canRetry?: boolean
}

/** The items of one type that share an outcome, each with its reason. */
function ProblemItems({
  organizationId,
  section,
  problem,
  asOf,
  onRetry,
  canRetry = true,
}: ProblemItemsProps) {
  const { filter } = problem
  const list = useGleanImportItems(organizationId, { section, filter, asOf })
  const items = list.data?.pages.flatMap((page) => page.items)
  if (!items) {
    return (
      <li>
        {list.isError ? (
          <LoadFailed
            message="Couldn't load these items"
            isRetrying={list.isFetching}
            onRetry={() => void list.refetch()}
          />
        ) : null}
      </li>
    )
  }
  return (
    <>
      {items.map((item) => (
        <li
          key={item.id}
          className='flex items-start gap-x-3 gap-y-1 py-1.5 text-sm max-sm:flex-wrap'
        >
          <Badge variant={problem.variant} className='mt-0.5 w-[58px] justify-center'>
            {problem.label}
          </Badge>
          <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
            <OverflowText label={item.title || 'Untitled'} className='text-[var(--text-primary)]' />
            <span className='text-caption text-pretty text-[var(--text-muted)]'>
              {'reason' in problem ? problem.reason : describeOutcome(item, filter === KEPT.filter)}
            </span>
          </div>
          <div className='flex shrink-0 items-center gap-1 empty:hidden max-sm:w-full max-sm:pl-[62px]'>
            <GleanSourceLink item={item} />
            {/* A tick shows before the server has worked out what it changes. */}
            {item.selected && item.retryable && onRetry && (
              <Chip
                variant='border-shadow'
                leftIcon={RefreshCw}
                onClick={() => onRetry(item.id)}
                disabled={!canRetry}
                aria-label={`Try again: ${item.title || 'Untitled'}`}
              >
                Try again
              </Chip>
            )}
          </div>
        </li>
      ))}
      {list.isError && !list.isFetchNextPageError && (
        <li>
          <LoadFailed
            message="Couldn't refresh these items"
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
  account: ReactNode
  /** Null while Glean cannot be read at all. */
  onRetry: ((ids?: string[]) => void) | null
  canRetry: boolean
}

/** What came over, what didn't and why, and what is left for the person to do. */
export function ReportView({
  organizationId,
  state,
  report,
  asOf,
  account,
  onRetry,
  canRetry,
}: ReportViewProps) {
  const { latestRun: run } = state
  const shown = sectionsOf(state)
  const sections = shown.flatMap((section) => {
    const counts = report.sections.find((row) => row.section === section)
    return counts && counts.selected + counts.imported > 0 ? [{ section, counts }] : []
  })
  const total = (count: (counts: (typeof sections)[number]['counts']) => number) =>
    sections.reduce((sum, { counts }) => sum + count(counts), 0)
  const retryable = total((counts) => counts.retryable)
  /** Retries everything, so it sits on a section whose rows it retries, and on one only. */
  const retryAll = onRetry && retryable > 1 && (
    <Chip onClick={() => onRetry()} disabled={!canRetry}>
      Try all again
    </Chip>
  )
  const retryAllOn =
    total((counts) => counts.retryableLeftOut) > 0
      ? 'problems'
      : total((counts) => counts.retryableInPart) > 0
        ? UNFINISHED.filter
        : null
  const problems = sections.flatMap(({ section, counts }) =>
    // A type that is blocked whole says why on its own row, not again for every item.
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
  /** By its counts alone: a copy can outlive every file that puts its type among the contents. */
  const rowsWith = (isCounted: (counts: GleanImportReport['sections'][number]) => boolean) =>
    shown.filter((section) =>
      report.sections.some((counts) => counts.section === section && isCounted(counts))
    )
  const toLookAt = [
    { problem: KEPT, rows: rowsWith(({ keptSimEdit }) => keptSimEdit > 0) },
    ...[UNSURE, UNFINISHED, PARTIAL].map((problem) => ({
      problem,
      rows: rowsWith(({ notes }) => notes.some(({ note }) => note === problem.filter)),
    })),
  ].filter(({ rows }) => rows.length > 0)
  const activity =
    run && isRunGoing(run) && run.status !== 'paused'
      ? run.trigger === 'retry'
        ? 'Trying again…'
        : 'Syncing with Glean…'
      : null

  return (
    <>
      <DestinationCard state={state} report={report} stage='after' />
      <SettingsSection
        label='Contents'
        action={
          <span
            className='flex items-center gap-2 text-caption text-[var(--text-muted)]'
            role='status'
          >
            {activity ? (
              <>
                <Spinner />
                {activity}
              </>
            ) : (
              report.lastRunCompletedAt && `Last synced ${formatMoment(report.lastRunCompletedAt)}`
            )}
          </span>
        }
      >
        <div className='flex flex-col gap-2'>
          <ContentList organizationId={organizationId} state={state} report={report} asOf={asOf} />
          {notSynced > 0 && !activity && state.enabled && (
            <p className='text-caption text-pretty text-[var(--text-primary)]' role='status'>
              {notSynced === 1
                ? "1 selected item hasn't come over yet. Sync to bring it in."
                : `${notSynced.toLocaleString()} selected items haven't come over yet. Sync to bring them in.`}
            </p>
          )}
        </div>
      </SettingsSection>

      <AgentSteps
        organizationId={organizationId}
        workspaceId={state.personalWorkspaceId}
        report={report}
        asOf={asOf}
      />

      {toLookAt.map(({ problem, rows }) => (
        <SettingsSection
          key={problem.filter}
          label={problem.heading}
          action={retryAllOn === problem.filter && retryAll}
        >
          <ul className='flex flex-col'>
            {rows.map((section) => (
              <ProblemItems
                key={section}
                organizationId={organizationId}
                section={section}
                problem={problem}
                asOf={asOf}
                onRetry={problem === UNFINISHED && onRetry ? (id) => onRetry([id]) : null}
                canRetry={canRetry}
              />
            ))}
          </ul>
        </SettingsSection>
      ))}

      {problems.length > 0 && (
        <SettingsSection label="Didn't come over" action={retryAllOn === 'problems' && retryAll}>
          <ul className='flex flex-col'>
            {problems.map(({ section, problem }) => (
              <ProblemItems
                key={`${section}-${problem.filter}`}
                organizationId={organizationId}
                section={section}
                problem={problem}
                asOf={asOf}
                onRetry={onRetry && ((id) => onRetry([id]))}
                canRetry={canRetry}
              />
            ))}
          </ul>
        </SettingsSection>
      )}

      <KeepImporting organizationId={organizationId} state={state} report={report} />
      <div className='flex flex-wrap items-start justify-between gap-x-4 gap-y-2'>
        <p className='min-w-0 flex-1 basis-[220px] text-caption text-pretty text-[var(--text-muted)]'>
          {report.whatsLeft.some(({ action }) => action === 'share_again') &&
            `Share again anything others need. ${describePrivacy(shown)}`}
        </p>
        {account}
      </div>
    </>
  )
}
