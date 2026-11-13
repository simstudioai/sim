'use client'

import { useId, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { ActionMenu, type MenuAction } from '@sim/emcn/menu/action-menu'
import { ChoiceMenu } from '@sim/emcn/menu/choice-menu'
import { OverflowText } from '@sim/emcn/overflow-text'
import { DateRangePicker } from '@sim/emcn/picker/date-picker'
import { MultiSelect } from '@sim/emcn/picker/multi-select'
import { useSearchParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { workspacePath } from '@/lib/navigation/paths'
import { ListEnd, type ListEndProps } from '@/app/(product)/_components/workspace/list-end/list-end'
import {
  RUN_STATUS_LABEL,
  RunStatusText,
  RunTriggerLabel,
} from '@/app/(product)/_components/workspace/logs/run-status/run-status'
import { WorkspaceTabPage } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import {
  formatComputeUnits,
  formatDuration,
} from '@/app/(product)/_components/workspace/workspace-session/format'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import {
  useRevealedRecord,
  useRevealRow,
} from '@/app/(product)/_components/workspace/workspace-session/workspace-session'
import { platformHref } from '@/app/(product)/_lib/navigation'
import { formatRelativeTime } from '@/app/(product)/_lib/shared/time'
import type { RunSummary, TabWorkspace } from '@/app/(product)/_lib/shared/workspace-records'
import {
  RUN_PERIODS,
  RUN_SORTS,
  RUN_STATUSES,
  runListParams,
  serializeRunList,
} from '@/app/(product)/_lib/workspace-views'
import styles from '@/app/(product)/workspace/[workspaceId]/logs/_components/run-list/run-list.module.css'

const SORT_LABEL: Record<(typeof RUN_SORTS)[number], string> = {
  newest: 'Started newest first',
  oldest: 'Started oldest first',
  duration: 'Duration longest first',
  cu: 'Compute Units highest first',
}

const PERIOD_LABEL: Record<(typeof RUN_PERIODS)[number], string> = {
  all: 'All time',
  '30m': 'Past 30 minutes',
  '1h': 'Past hour',
  '6h': 'Past 6 hours',
  '12h': 'Past 12 hours',
  '24h': 'Past 24 hours',
  '3d': 'Past 3 days',
  '7d': 'Past 7 days',
  '14d': 'Past 14 days',
  '30d': 'Past 30 days',
  custom: 'Custom range',
}

const COLUMNS = [
  { key: 'workflow', label: 'Workflow', kind: 'text', primary: true },
  { key: 'status', label: 'Status', kind: 'status' },
  { key: 'trigger', label: 'Trigger', kind: 'text', showFrom: 'wide' },
  { key: 'duration', label: 'Duration', kind: 'number', showFrom: 'compact' },
  // Wide enough for its caption, which is longer than a number column's values.
  { key: 'cu', label: 'Compute Units', kind: 'number', showFrom: 'wide', share: '11%' },
  { key: 'started', label: 'Started', kind: 'number' },
] as const

export interface RunFilterOption {
  value: string
  label: string
}

/** A row's own commands, around the copy actions every row has. */
export interface RunRowActions {
  /** Retry or stop the run, first in the menu. */
  commands: readonly MenuAction[]
  /** Open its workflow or snapshot, after the copy actions. */
  links: readonly MenuAction[]
}

interface RunListProps {
  /** How the page's read stands; ready when omitted. */
  read?: WorkspaceRead
  workspace: TabWorkspace
  /** The surface's single reference instant for start ages. */
  referenceTime: number | null
  /** The runs the view's period, filters and sort select, in order, as far as they have been read. */
  runs: readonly RunSummary[]
  /** What the Trigger, Workflow and Folder filters offer; no folders leaves the Folder filter out. */
  triggers: readonly RunFilterOption[]
  workflows: readonly RunFilterOption[]
  folders?: readonly RunFilterOption[]
  /** Reading further down the list; the page refreshes itself, so new runs join on their own. */
  more: ListEndProps
  /** Told the index of the last run in view as the reader scrolls, so a refresh can keep their place. */
  onRowsInView?: (lastIndex: number) => void
  /** A row's commands on its ellipsis and right-click; without them a row has no menu. */
  rowActions?: (run: RunSummary) => RunRowActions
  /** Where Export downloads the view's runs as CSV, and whether the viewer may. */
  exportAction?: { href: string; disabled: boolean }
}

/**
 * Every run in the workspace, newest first (docs/platform-brief.md L597–603): the resource tabs'
 * DataTable with a single selection and no search. A row opens the run's trace; selecting one puts
 * its commands at the top of the table, and its "…" and right-click carry legacy's menu. The
 * period, filters and sort live in the URL, and new runs join as the page refreshes.
 */
export function RunList({
  read,
  workspace,
  referenceTime,
  runs,
  triggers,
  workflows,
  folders = [],
  more,
  onRowsInView,
  rowActions,
  exportAction,
}: RunListProps) {
  const search = useSearchParams()
  const periodId = useId()
  const { copy } = useClipboard()
  const [choosingRange, setChoosingRange] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [view, setView] = useQueryStates(runListParams, { history: 'replace', shallow: true })
  const filtered =
    view.period !== 'all' ||
    view.status !== 'all' ||
    view.trigger.length > 0 ||
    view.workflow.length > 0 ||
    view.folder.length > 0
  const customRange =
    view.period === 'custom' && view.start && view.end ? { start: view.start, end: view.end } : null
  const base = workspacePath(workspace.id, 'logs')
  const runPath = (id: string) => `${base}/${encodeURIComponent(id)}`
  const runHref = (id: string) => serializeRunList(platformHref(runPath(id), search), view)
  const revealedRun = useRevealedRecord()
  const clearFilters = () =>
    void setView({
      period: null,
      start: null,
      end: null,
      status: null,
      trigger: null,
      workflow: null,
      folder: null,
    })

  /** Legacy's row menu: the run's commands, its ID and link, where it opens, then the page's filters. */
  function rowMenu(run: RunSummary): readonly MenuAction[] {
    const own = rowActions?.(run)
    const filteredByThis = view.workflow.length === 1 && view.workflow[0] === run.workflow.id
    return [
      ...(own?.commands ?? []),
      {
        id: 'copy-id',
        label: 'Copy run ID',
        icon: 'I006',
        separatorBefore: Boolean(own?.commands.length),
        onSelect: () => void copy(run.id),
      },
      {
        id: 'copy-link',
        label: 'Copy link',
        icon: 'link',
        onSelect: () => void copy(new URL(runPath(run.id), window.location.origin).href),
      },
      ...(own?.links ?? []),
      ...(filteredByThis
        ? []
        : [
            {
              id: 'filter-workflow',
              label: 'Filter by workflow',
              icon: 'filter' as const,
              separatorBefore: true,
              disabled: !run.workflow.id,
              onSelect: () => void setView({ workflow: [run.workflow.id] }),
            },
          ]),
      ...(filtered
        ? [
            {
              id: 'clear-filters',
              label: 'Clear filters',
              icon: 'I105' as const,
              separatorBefore: filteredByThis,
              onSelect: clearFilters,
            },
          ]
        : []),
    ]
  }

  const selectedRun = runs.find((run) => run.id === selectedIds[0])
  const selectedActions = selectedRun && rowActions?.(selectedRun)

  const filters = (
    <div className={styles.filters}>
      <ChoiceMenu
        label='Status'
        size='default'
        options={RUN_STATUSES.map((status) => ({
          value: status,
          label: status === 'all' ? 'All statuses' : RUN_STATUS_LABEL[status],
        }))}
        value={view.status}
        onValueChange={(status) =>
          void setView({
            status: RUN_STATUSES.find((value) => value === status && value !== 'all') ?? null,
          })
        }
      />
      <MultiSelect
        label='Trigger'
        variant='text'
        placeholder='All triggers'
        searchLabel='Search triggers'
        options={triggers}
        value={view.trigger}
        onValueChange={(trigger) => void setView({ trigger })}
      />
      <MultiSelect
        label='Workflow'
        variant='text'
        placeholder='All workflows'
        searchLabel='Search workflows'
        options={workflows}
        value={view.workflow}
        onValueChange={(workflow) => void setView({ workflow })}
      />
      {folders.length > 0 && (
        <MultiSelect
          label='Folder'
          variant='text'
          placeholder='All folders'
          searchLabel='Search folders'
          options={folders}
          value={view.folder}
          onValueChange={(folder) => void setView({ folder })}
        />
      )}
      <ChoiceMenu
        id={periodId}
        label='Period'
        size='default'
        options={RUN_PERIODS.map((period) => ({ value: period, label: PERIOD_LABEL[period] }))}
        value={choosingRange ? 'custom' : view.period}
        onValueChange={(period) => {
          const preset = RUN_PERIODS.find((value) => value === period && value !== 'custom')
          setChoosingRange(!preset)
          if (preset)
            void setView({ period: preset === 'all' ? null : preset, start: null, end: null })
        }}
      />
      {(choosingRange || view.period === 'custom') && (
        <DateRangePicker
          label='Custom range'
          labelHidden
          withTime
          open={choosingRange}
          onOpenChange={(open) => {
            setChoosingRange(open)
            if (!open && !customRange) document.getElementById(periodId)?.focus()
          }}
          value={customRange}
          onValueChange={(range) => {
            if (range) void setView({ period: 'custom', start: range.start, end: range.end })
          }}
        />
      )}
    </div>
  )

  const controls = (
    <>
      {filtered && <Button onClick={clearFilters}>Clear filters</Button>}
      {filters}
      <ActionMenu
        label='Sort runs'
        icon='I050'
        triggerSize='default'
        align='end'
        actions={RUN_SORTS.map((sort) => ({
          id: sort,
          label: SORT_LABEL[sort],
          checked: view.sort === sort,
          onSelect: () => void setView({ sort: sort === 'newest' ? null : sort }),
        }))}
      />
      {exportAction && (
        <Button
          variant='outline'
          disabled={exportAction.disabled}
          href={exportAction.disabled ? undefined : exportAction.href}
        >
          Export
        </Button>
      )}
    </>
  )

  return (
    <WorkspaceTabPage
      read={read?.status === 'pending' ? undefined : read}
      workspace={workspace}
      current='logs'
      table
    >
      <DataTable
        title='Runs'
        titleHidden
        empty={
          read?.status === 'pending' ? 'No runs yet' : filtered ? 'No matching runs' : 'No runs yet'
        }
        toolbarEnd={controls}
        virtualized={{ keepRowId: revealedRun, onRowsInView }}
        rowActions={Boolean(rowActions)}
        columns={COLUMNS}
        selection={
          rowActions
            ? {
                single: true,
                selectedIds: selectedRun ? [selectedRun.id] : [],
                onChange: setSelectedIds,
                rowLabel: (row) => `the ${String(row.values.workflow ?? '')} run`,
                actions: selectedActions && (
                  <>
                    {[...selectedActions.commands, ...selectedActions.links].map((action) =>
                      action.children ? null : (
                        <Button
                          key={action.id}
                          disabled={action.disabled}
                          disabledReason={action.disabledReason}
                          onClick={action.onSelect}
                        >
                          {action.label}
                        </Button>
                      )
                    )}
                  </>
                ),
              }
            : undefined
        }
        rows={(read?.status === 'pending' ? [] : runs).map((run) => ({
          id: run.id,
          href: runHref(run.id),
          values: { workflow: run.workflow.name },
          cells: {
            workflow: <RunName run={run} />,
            status: <RunStatusText status={run.status} />,
            trigger: (
              <span className={styles.secondary}>
                <RunTriggerLabel trigger={run.trigger} />
              </span>
            ),
            duration: <span className={styles.secondary}>{formatDuration(run.durationMs)}</span>,
            cu: <span className={styles.secondary}>{formatComputeUnits(run.cu, 'compact')}</span>,
            started: (
              <span className={styles.secondary}>
                {formatRelativeTime(run.startedAt, referenceTime)}
              </span>
            ),
          },
          menu: rowActions
            ? { label: `Actions for the ${run.workflow.name} run`, actions: () => rowMenu(run) }
            : undefined,
        }))}
      />
      {read?.status !== 'pending' && (
        <ListEnd
          hasMore={more.hasMore}
          onLoadMore={more.onLoadMore}
          loading={more.loading}
          error={more.error}
        />
      )}
    </WorkspaceTabPage>
  )
}

/** A run's workflow name: the run last stepped to in its details scrolls into view on return. */
function RunName({ run }: { run: RunSummary }) {
  const revealRow = useRevealRow(run.id)
  return (
    <span ref={revealRow} className={styles.name}>
      <OverflowText text={run.workflow.name}>{run.workflow.name}</OverflowText>
    </span>
  )
}
