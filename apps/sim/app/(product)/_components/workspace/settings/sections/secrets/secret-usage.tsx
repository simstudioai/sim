'use client'

import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { FailureNotice } from '@sim/emcn/status'
import { workspacePath } from '@/lib/navigation/paths'
import { Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  BLOCK_NAMES,
  DELETED_WORKFLOW_LABEL,
  type SecretUsageEntryPayload,
  type SecretUsageScope,
  useSecretUsage,
} from '@/app/(product)/_lib/data/secrets'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { formatTimestamp } from '@/app/(product)/_lib/shared/time'
import { coreTriggerLabel, triggerLabel } from '@/app/(product)/_lib/shared/trigger-labels'

/** A core trigger's label, then an integration trigger's block name, then its id in words. */
function usageTriggerLabel(trigger: string) {
  return coreTriggerLabel(trigger) ?? BLOCK_NAMES[trigger] ?? triggerLabel(trigger)
}

/** What used the secret, in the reader's terms rather than the storage enum's. */
function usedBy(entry: SecretUsageEntryPayload) {
  if (entry.source === 'copilot') return 'Sim agent'
  if (entry.source === 'mcp') return 'MCP server'
  return entry.workflowName ?? DELETED_WORKFLOW_LABEL
}

const COLUMNS = [
  { key: 'timestamp', label: 'Timestamp', kind: 'text', width: 'compact' },
  { key: 'trigger', label: 'Trigger', kind: 'text', width: 'compact' },
  { key: 'usedBy', label: 'Used by', kind: 'text', primary: true },
  { key: 'actor', label: 'Actor', kind: 'text', dropOrder: 1 },
] as const

interface SecretUsageProps {
  workspaceId: string
  secretName: string
  scope: SecretUsageScope
}

/**
 * One secret's usage trail. Rows are per-day buckets: the time is the day's latest use, and a run
 * count shows only above one. A run whose log has aged out keeps its link, disabled with the reason.
 */
export function SecretUsage({ workspaceId, secretName, scope }: SecretUsageProps) {
  const hrefFor = usePlatformHref()
  const { data, isPending, isError, isFetching, refetch } = useSecretUsage({
    workspaceId,
    name: secretName,
    scope,
  })

  if (isError)
    return (
      <FailureNotice
        message='Could not load usage.'
        retrying={isFetching}
        onRetry={() => void refetch()}
      />
    )
  if (isPending) return null
  if (data.entries.length === 0) return <Muted>This secret has not been used yet</Muted>

  return (
    <DataTable
      title='Secret usage'
      titleHidden
      columns={COLUMNS}
      rowActions
      rows={data.entries.map((entry) => ({
        id: entry.id,
        values: {
          timestamp: formatTimestamp(new Date(entry.lastUsedAt).getTime()),
          trigger: usageTriggerLabel(entry.lastTrigger ?? entry.source),
          usedBy: entry.useCount > 1 ? `${usedBy(entry)} · ${entry.useCount} runs` : usedBy(entry),
          actor: entry.actorName ?? 'Unknown',
        },
        action: entry.lastExecutionId ? (
          entry.lastExecutionAvailable ? (
            <Button
              iconLeft='I030'
              size='sm'
              href={hrefFor(
                workspacePath(workspaceId, `logs/${encodeURIComponent(entry.lastExecutionId)}`)
              )}
            >
              View log
            </Button>
          ) : (
            <Button
              iconLeft='I030'
              size='sm'
              disabled
              disabledReason='This run’s log is past your workspace’s retention window'
            >
              View log
            </Button>
          )
        ) : undefined,
      }))}
    />
  )
}
