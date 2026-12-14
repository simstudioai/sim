'use client'

import { getErrorMessage } from '@sim/utils/errors'
import { useQueryStates } from 'nuqs'
import { workspacePath } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { useRunPageCommands } from '@/app/(product)/_components/workspace/logs/live-runs/page-commands'
import {
  type RunFilterOption,
  RunList,
  type RunRowActions,
} from '@/app/(product)/_components/workspace/logs/run-list/run-list'
import { useWorkspaceNavigation } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  RUN_TRIGGER_OPTIONS,
  type RunCommandsTarget,
  runExportHref,
  useLiveRuns,
  useRunCommands,
  useRunFilterOptions,
} from '@/app/(product)/_lib/data/logs'
import { platformHref } from '@/app/(product)/_lib/navigation'
import type { RunSummary } from '@/app/(product)/_lib/shared/workspace-records'
import { runListParams, serializeRunList } from '@/app/(product)/_lib/workspace-views'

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
  const [view] = useQueryStates(runListParams)
  const live = useLiveRuns(workspaceId, view)
  const options = useRunFilterOptions(workspaceId)
  const now = useMinuteClock()
  const commands = useRunCommands(workspaceId)
  const exportHref = runExportHref(workspaceId, view)
  useRunPageCommands({ exportHref, canExport: commands.canExport })

  const stop = async (target: RunCommandsTarget, workflowId: string) => {
    try {
      await commands.stop(workflowId, target.executionId)
      toast.success('Run stopped')
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to stop run'))
    }
  }
  const retry = async (target: RunCommandsTarget, workflowId: string) => {
    try {
      await commands.retry(workflowId, target.executionId)
      toast.success('Retry started')
    } catch {
      toast.error('Failed to retry execution')
    }
  }
  const openWorkflow = (workflowId: string) =>
    window.open(
      workspacePath(workspaceId, `workflows/${encodeURIComponent(workflowId)}`),
      '_blank',
      'noopener,noreferrer'
    )
  const openSnapshot = (executionId: string) =>
    push(
      serializeRunList(
        platformHref(
          workspacePath(workspaceId, `workflows/runs/${encodeURIComponent(executionId)}`),
          search
        ),
        view
      )
    )

  function rowActions(run: RunSummary): RunRowActions {
    const target = live.commands.get(run.id)
    if (!target) return { commands: [], links: [] }
    const { workflowId, openWorkflowId } = target
    const stopping = target.stopping || commands.stopping(target.executionId)
    return {
      commands: [
        ...(target.retryable && workflowId
          ? [
              {
                id: 'retry',
                label: commands.retrying ? 'Retrying…' : 'Retry',
                icon: 'I055' as const,
                disabled: commands.retrying,
                onSelect: () => void retry(target, workflowId),
              },
            ]
          : []),
        ...(target.stoppable && workflowId && commands.canStop
          ? [
              {
                id: 'stop',
                label: stopping ? 'Stopping…' : 'Stop run',
                icon: 'I035' as const,
                disabled: stopping,
                onSelect: () => void stop(target, workflowId),
              },
            ]
          : []),
      ],
      links: [
        {
          id: 'open-workflow',
          label: 'Open workflow',
          icon: 'I030',
          disabled: !openWorkflowId,
          onSelect: () => {
            if (openWorkflowId) openWorkflow(openWorkflowId)
          },
        },
        {
          id: 'open-snapshot',
          label: 'Open snapshot',
          icon: 'eye',
          disabled: !target.snapshot,
          onSelect: () => openSnapshot(target.executionId),
        },
      ],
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
      exportAction={
        commands.exportOffered
          ? { href: exportHref, disabled: !commands.canExport || live.runs.length === 0 }
          : undefined
      }
      costHidden={!commands.canViewCost}
    />
  )
}
