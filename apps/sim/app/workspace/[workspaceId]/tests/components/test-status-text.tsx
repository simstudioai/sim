import type { WorkflowTestRecord } from '@/lib/api/contracts/workflow-tests'
import {
  StatusText,
  type StatusTone,
} from '@/app/workspace/[workspaceId]/components/resource/components/status-text'

type TestStatus = WorkflowTestRecord['status']

const TEST_STATUS: Record<TestStatus, { label: string; tone: StatusTone }> = {
  passing: { label: 'Passed', tone: 'settled' },
  failing: { label: 'Failed', tone: 'failed' },
  error: { label: "Didn't finish", tone: 'failed' },
  running: { label: 'Running', tone: 'active' },
  changed: { label: 'Changed', tone: 'settled' },
  not_run: { label: 'Not run', tone: 'settled' },
}

interface TestStatusTextProps {
  status: TestStatus
}

/** A test's latest outcome as {@link StatusText}, the way Logs shows a run's status. */
export function TestStatusText({ status }: TestStatusTextProps) {
  const config = TEST_STATUS[status]
  return <StatusText tone={config.tone}>{config.label}</StatusText>
}
