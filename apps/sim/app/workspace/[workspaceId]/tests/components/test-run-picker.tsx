'use client'

import { Badge, ChipDropdown } from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import type { WorkflowTestDetail } from '@/lib/api/contracts/workflow-tests'
import {
  StatusDot,
  StatusText,
  type StatusTone,
} from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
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
          <StatusDot tone={RUN_STATUS[shown.status].tone} label={RUN_STATUS[shown.status].label} />
          {runLabel(shown, shown.id === latestId)}
        </span>
      }
      onChange={(runId) => selectRun(key, runId === latestId ? null : runId)}
      options={runs.map((run) => ({
        value: run.id,
        iconElement: <StatusDot tone={RUN_STATUS[run.status].tone} />,
        label: (
          <span className='flex min-w-0 items-center gap-1.5'>
            <span className='min-w-0 flex-1'>{runLabel(run, run.id === latestId)}</span>
            <span className='text-caption text-[var(--text-muted)]'>{runResult(run)}</span>
            {run.version === 'draft' && <Badge>Draft</Badge>}
            {!run.current && <StatusText tone='settled'>Out of date</StatusText>}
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

const RUN_STATUS: Record<Run['status'], { label: string; tone: StatusTone }> = {
  passed: { label: 'Passed', tone: 'settled' },
  running: { label: 'Running', tone: 'active' },
  failed: { label: 'Failed', tone: 'failed' },
  error: { label: "Didn't finish", tone: 'failed' },
}
