'use client'

import { workspacePath } from '@/lib/navigation/paths'
import {
  type RunFilterOption,
  RunList,
  type RunRowActions,
} from '@/app/(product)/_components/workspace/logs/run-list/run-list'
import { useWorkspaceNavigation } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  RUN_TRIGGER_OPTIONS,
  useLiveRuns,
  useRunCommands,
  useRunFilterOptions,
  useRunListView,
} from '@/app/(product)/_lib/data/logs'
import { platformHref } from '@/app/(product)/_lib/navigation'
import type { RunSummary } from '@/app/(product)/_lib/shared/workspace-records'

interface LiveRunsProps {
  workspaceId: string
  /** The integrations the Trigger filter offers beside the core triggers, read on the server. */
  integrationTriggers: readonly RunFilterOption[]
}

/**
 * The workspace's runs, paged by the server in the URL's period, filters and sort. A row's menu
 * retries, stops and opens the run as legacy's does.
 */
export function LiveRuns({ workspaceId, integrationTriggers }: LiveRunsProps) {
  const { push, search } = useWorkspaceNavigation()
  const view = useRunListView(workspaceId)
  const live = useLiveRuns(workspaceId, view)
  const options = useRunFilterOptions(workspaceId)
  const now = useMinuteClock()
  const commands = useRunCommands(workspaceId)

  const openWorkflow = (workflowId: string) =>
    push(
      platformHref(
        workspacePath(workspaceId, `workflows/${encodeURIComponent(workflowId)}`),
        search
      )
    )

  function rowActions(run: RunSummary): RunRowActions {
    const target = live.commands.get(run.id)
    if (!target) return {}
    const { workflowId, openWorkflowId } = target
    const stopping = target.stopping || commands.stopping(target.executionId)
    return {
      retry:
        target.retryable && workflowId
          ? {
              id: 'retry',
              label: commands.retrying ? 'Retrying…' : 'Retry',
              icon: 'I065',
              disabled: commands.retrying,
              onSelect: () => void commands.retry(workflowId, target.executionId),
            }
          : undefined,
      openWorkflow: {
        id: 'open-workflow',
        label: 'Open workflow',
        icon: 'I030',
        disabled: !openWorkflowId,
        onSelect: () => {
          if (openWorkflowId) openWorkflow(openWorkflowId)
        },
      },
      stop:
        target.stoppable && workflowId && commands.canStop
          ? {
              id: 'stop',
              label: stopping ? 'Stopping…' : 'Stop run',
              icon: 'I035',
              disabled: stopping,
              onSelect: () => void commands.stop(workflowId, target.executionId),
            }
          : undefined,
    }
  }

  return (
    <RunList
      read={live.read}
      workspace={{ id: workspaceId, live: true }}
      referenceTime={now}
      runs={live.runs}
      triggers={[...RUN_TRIGGER_OPTIONS, ...integrationTriggers]}
      workflows={options.workflows}
      folders={options.folders}
      more={live.more}
      onRowsInView={live.onRowsInView}
      rowActions={rowActions}
      costHidden={!commands.canViewCost}
    />
  )
}
