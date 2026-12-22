import { cn } from '@sim/emcn'
import type { WorkflowTestRecord } from '@/lib/api/contracts/workflow-tests'

type TestStatus = WorkflowTestRecord['status']

const TEST_STATUS: Record<TestStatus, { label: string; textClass: string }> = {
  passing: { label: 'Passed', textClass: 'text-[var(--text-muted)]' },
  failing: { label: 'Failed', textClass: 'text-[var(--text-error)]' },
  error: { label: 'Didn’t run', textClass: 'text-[var(--text-error)]' },
  running: { label: 'Running', textClass: 'text-[var(--brand-accent)]' },
  changed: { label: 'Changed', textClass: 'text-[var(--text-muted)]' },
  not_run: { label: 'Not run', textClass: 'text-[var(--text-muted)]' },
}

interface TestStatusTextProps {
  status: TestStatus
}

/** A test's latest outcome as coloured text, the way Logs shows a run's status. */
export function TestStatusText({ status }: TestStatusTextProps) {
  const config = TEST_STATUS[status]
  return (
    <span className={cn('truncate text-sm whitespace-nowrap', config.textClass)}>
      {config.label}
    </span>
  )
}
