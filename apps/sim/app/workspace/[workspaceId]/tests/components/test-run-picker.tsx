'use client'

import { Badge, ChipDropdown, cn } from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import type { WorkflowTestDetail } from '@/lib/api/contracts/workflow-tests'
import { testRunSelectionKey, useTestRunSelectionStore } from '@/stores/workflow-tests/store'

type Run = WorkflowTestDetail['history'][number]

interface TestRunPickerProps {
  workspaceId: string
  name: string
  detail: WorkflowTestDetail
}

/** Chooses which run the test's results show; the latest unless another is picked. */
export function TestRunPicker({ workspaceId, name, detail }: TestRunPickerProps) {
  const key = testRunSelectionKey(workspaceId, name)
  const selectedRunId = useTestRunSelectionStore((state) => state.selectedRunIds[key])
  const selectRun = useTestRunSelectionStore((state) => state.selectRun)
  const runs = detail.history
  const latestId = detail.latestRun?.id
  const shownId = detail.latestRun?.status === 'running' ? latestId : (selectedRunId ?? latestId)
  const shown = runs.find((run) => run.id === shownId)
  if (!shown) return null

  return (
    <ChipDropdown
      align='start'
      value={shown.id}
      displayLabel={
        <span className='inline-flex min-w-0 items-center gap-2'>
          <RunDot run={shown} />
          {runLabel(shown, shown.id === latestId)}
        </span>
      }
      onChange={(runId) => selectRun(key, runId === latestId ? null : runId)}
      options={runs.map((run) => ({
        value: run.id,
        iconElement: <RunDot run={run} />,
        label: (
          <span className='flex min-w-0 items-center gap-1.5'>
            <span className='min-w-0 flex-1'>{runLabel(run, run.id === latestId)}</span>
            <span className='text-caption text-[var(--text-muted)]'>{runResult(run)}</span>
            {run.version === 'draft' && <Badge>Draft</Badge>}
            {!run.current && <Badge variant='amber'>Out of date</Badge>}
          </span>
        ),
      }))}
    />
  )
}

function runLabel(run: Run, latest: boolean): string {
  const when = formatRelativeTime(run.completedAt ?? run.startedAt)
  return latest ? `Latest · ${when}` : when
}

function runResult(run: Run): string {
  if (run.status === 'passed' || run.status === 'failed') {
    return `${run.passed}/${run.passed + run.failed}`
  }
  return run.status === 'error' ? "Didn't finish" : 'Running'
}

const RUN_DOT: Record<Run['status'], string> = {
  passed: 'bg-[var(--badge-success-text)]',
  running: 'bg-[var(--badge-amber-text)]',
  failed: 'bg-[var(--badge-error-text)]',
  error: 'bg-[var(--badge-error-text)]',
}

interface RunDotProps {
  run: Run
}

function RunDot({ run }: RunDotProps) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full', RUN_DOT[run.status])} />
}
