'use client'

import { useMemo } from 'react'
import { ChipLink, EmptyLine } from '@sim/emcn'
import { Eye } from '@sim/emcn/icons'
import { formatCount, formatDateTime } from '@sim/utils/formatting'
import { SettingsActionChip } from '@/components/settings/settings-header'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { SecretUsageEntryPayload, SecretUsageScope } from '@/lib/api/contracts'
import { DELETED_WORKFLOW_LABEL } from '@/lib/workflows/labels'
import { FloatingOverflowText } from '@/app/workspace/[workspaceId]/components/resource/components/floating-overflow-text'
import { TriggerLabel } from '@/app/workspace/[workspaceId]/logs/utils'
import {
  ActivityLog,
  type ActivityLogEntry,
} from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSecretUsage } from '@/hooks/queries/credentials'

/**
 * The disabled twin of the View log chip, for a run whose log has been pruned. Routed through
 * the shared settings chip so it carries the platform's disabled tooltip treatment — including
 * the pointer-events handling a disabled button needs for the tooltip to fire at all.
 */
const EXPIRED_LOG_ACTION = {
  id: 'view-log',
  label: 'View log',
  icon: Eye,
  disabled: true,
  disabledReason: "This run's log is past your workspace's retention window",
  onSelect: () => {},
} as const

interface SecretUsagePanelProps {
  workspaceId: string
  secretName: string
  scope: SecretUsageScope
}

/** What used the secret, in the reader's terms rather than the storage enum's. */
function usedBy(entry: SecretUsageEntryPayload): string {
  if (entry.source === 'copilot') return 'Sim agent'
  if (entry.source === 'mcp') return 'MCP server'
  return entry.workflowName ?? DELETED_WORKFLOW_LABEL
}

/**
 * One secret's usage trail.
 *
 * Rows are per-day buckets, so the timestamp is the most recent use in that day and the run
 * count only appears when it is above one — a "1 run" on every row is noise, not data. The
 * trigger label is the Logs page's own, so a row reads the same here as at the run it links to.
 */
export function SecretUsagePanel({ workspaceId, secretName, scope }: SecretUsagePanelProps) {
  const usage = useSecretUsage({ workspaceId, name: secretName, scope })
  const { data, isPending, isError, error, isFetching, refetch } = usage

  const entries = useMemo<ActivityLogEntry[]>(
    () =>
      (data?.entries ?? []).map((entry) => ({
        id: entry.id,
        timestamp: formatDateTime(new Date(entry.lastUsedAt)),
        event: <TriggerLabel trigger={entry.lastTrigger ?? entry.source} />,
        /** Plain text, so the name sits flush with the row's detail line below it. */
        description: (
          <span className='flex min-w-0 items-center gap-2'>
            <FloatingOverflowText label={usedBy(entry)} className='block' />
            {entry.useCount > 1 && (
              <span className='shrink-0 text-[var(--text-muted)]'>
                {formatCount(entry.useCount)} runs
              </span>
            )}
          </span>
        ),
        actor: entry.actorName ?? 'Unknown',
        /**
         * Three states, not two. A row with no execution id never had a run to link (Sim agent
         * and MCP resolutions have none). A row whose run has since been pruned — usage
         * outlives logs on purpose — keeps the chip but disables it, so the reader learns the
         * log expired instead of clicking into an empty Logs view.
         * The negative margin lets the 32px chip overhang the row's text line instead of
         * growing it, so a row with a link is the same height as one without.
         */
        trailing: entry.lastExecutionId ? (
          entry.lastExecutionAvailable ? (
            <ChipLink
              variant='border-shadow'
              prefetch={false}
              href={`/workspace/${workspaceId}/logs?executionId=${entry.lastExecutionId}`}
              className='-my-1'
            >
              View log
            </ChipLink>
          ) : (
            <span className='-my-1 inline-flex'>
              <SettingsActionChip action={EXPIRED_LOG_ACTION} />
            </span>
          )
        ) : undefined,
      })),
    [data?.entries, workspaceId]
  )

  const loadError = isError && (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load usage"
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )

  if (isBlockingQueryError(usage)) return loadError
  if (isPending) return null

  return (
    <>
      {loadError}
      <ActivityLog entries={entries} emptyState={<EmptyLine>No usage yet</EmptyLine>} />
    </>
  )
}
