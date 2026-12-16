'use client'

import { Badge, Chip, ChipLink, OverflowText, toast } from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import type {
  GleanImport,
  GleanImportItemsQuery,
  GleanImportReport,
} from '@/lib/api/contracts/glean-import'
import { organizationRoutes } from '@/lib/navigation/paths'
import { DailyImporting } from '@/app/o/[organizationId]/settings/components/glean-import/choose-view'
import {
  describeLeftToDo,
  describeNote,
  describeNotImportable,
  describeOutcome,
  formatDay,
  formatMoment,
  IMPORTED_SECTIONS,
  type ImportedSection,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { folderedResourceListHref } from '@/app/workspace/[workspaceId]/components/folders'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  isRunGoing,
  useGleanImportItems,
  useUpdateGleanImportSelection,
} from '@/hooks/queries/glean-import'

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
  const update = useUpdateGleanImportSelection(organizationId)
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
    PROBLEMS.filter(({ count }) => counts[count] > 0).map((problem) => ({ section, problem }))
  )
  const kept = sections.filter(({ counts }) => counts.keptSimEdit > 0)
  const notes = sections.flatMap(({ section, counts }) => [
    ...counts.notes.map(({ note, count }) => ({
      key: `${section}-${note}`,
      text: describeNote(note, count),
    })),
    ...(counts.notImportable > 0
      ? [
          {
            key: `${section}-left`,
            text: `${SECTION_COPY[section].label}: ${describeNotImportable(section, counts.notImportable)}`,
          },
        ]
      : []),
  ])
  const leftToDo = report.whatsLeft.flatMap(({ action }) => describeLeftToDo(action) ?? [])
  const activity =
    run && isRunGoing(run) && run.status !== 'paused'
      ? run.trigger === 'retry'
        ? 'Trying again'
        : 'Checking Glean for anything new'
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
              report.lastRunCompletedAt && `Last checked ${formatMoment(report.lastRunCompletedAt)}`
            )}
          </p>
        </div>
        {account}
      </div>

      <SettingsSection label='Imported'>
        <ul className='flex flex-col gap-1'>
          {sections.map(({ section, counts }) => (
            <li key={section} className='flex min-h-[30px] items-center gap-3 text-sm'>
              <span className='min-w-0 flex-1 text-[var(--text-body)]'>
                {SECTION_COPY[section].label}
              </span>
              <span className='shrink-0 text-[var(--text-muted)]'>
                {counts.imported.toLocaleString()} of{' '}
                {Math.max(counts.selected, counts.imported).toLocaleString()}
              </span>
              <span className='flex w-[124px] shrink-0 justify-end'>
                {counts.destination?.type === 'meeting' ? (
                  <ChipLink href={organizationRoutes(organizationId).meetings}>
                    Open Meetings
                  </ChipLink>
                ) : (
                  counts.destination?.id &&
                  counts.destination.workspaceId && (
                    <ChipLink
                      href={folderedResourceListHref(
                        'file',
                        counts.destination.workspaceId,
                        counts.destination.id
                      )}
                    >
                      Open folder
                    </ChipLink>
                  )
                )}
              </span>
            </li>
          ))}
        </ul>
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

      {notes.length > 0 && (
        <SettingsSection label='Good to know'>
          <ul className='flex flex-col gap-2 text-[var(--text-body)] text-sm'>
            {notes.map(({ key, text }) => (
              <li key={key} className='text-pretty'>
                {text}
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}

      {leftToDo.length > 0 && (
        <SettingsSection label="What's left">
          <ul className='flex flex-col gap-2 text-[var(--text-body)] text-sm'>
            {leftToDo.map((text) => (
              <li key={text} className='text-pretty'>
                {text}
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}

      {!isOver && (
        <DailyImporting
          shutoffAt={state.shutoffAt}
          checked={state.keepImporting}
          onCheckedChange={(keepImporting) =>
            update.mutate(
              { body: { keepImporting } },
              {
                onError: (error) =>
                  toast.error(getErrorMessage(error, "Couldn't change daily importing")),
              }
            )
          }
        />
      )}
      {report.availableUntil && (
        <p className='text-[var(--text-muted)] text-caption'>
          This report is kept until {formatDay(report.availableUntil)}. What you imported isn't
          affected.
        </p>
      )}
    </>
  )
}
