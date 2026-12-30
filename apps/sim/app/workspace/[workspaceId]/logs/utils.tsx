import type { ComponentType, SVGProps } from 'react'
import { cn } from '@sim/emcn'
import {
  Blimp,
  Box,
  Clock,
  Code,
  Cursor,
  MessageSquareText,
  Play,
  Server,
  Webhook,
  Workflow,
} from '@sim/emcn/icons'
import { getIntegrationMetadata } from '@/lib/logs/get-trigger-options'
import { DELETED_WORKFLOW_LABEL } from '@/lib/workflows/labels'
import {
  StatusText,
  type StatusTone,
} from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import { getBlockDisplay } from '@/blocks/display'
import { CORE_TRIGGER_TYPES, type CoreTriggerType } from '@/stores/logs/filters/types'

/**
 * Resolves the workflow a log row points at, or null when there is nowhere to
 * navigate. Sim agent jobs have no workflow of their own, a deleted workflow
 * leaves both id fields empty, and an archived workflow keeps its id but can no
 * longer be opened.
 *
 * Single source of truth for "is this log's workflow reachable" — the list row,
 * its context menu, and the details panel must agree, or a row can render as
 * "Deleted workflow" while still linking somewhere.
 */
export function resolveLogWorkflowId(log: {
  trigger?: string | null
  workflowId?: string | null
  workflow?: { id?: string; archivedAt?: string | null } | null
}): string | null {
  if (log.trigger === 'mothership' || log.workflow?.archivedAt) return null
  return log.workflow?.id || log.workflowId || null
}

/**
 * The workflow label a log row and its details panel show. An archived workflow keeps its name
 * (it just cannot be opened, see {@link resolveLogWorkflowId}); only a hard-deleted workflow, which
 * leaves no workflow id, reads as deleted.
 */
export function getLogWorkflowLabel(log: {
  trigger?: string | null
  workflowId?: string | null
  jobTitle?: string | null
  workflow?: { id?: string; name?: string | null; archivedAt?: string | null } | null
}): string {
  if (log.trigger === 'mothership') return log.jobTitle || 'Untitled job'
  return log.workflow?.id || log.workflowId
    ? log.workflow?.name || 'Unknown'
    : DELETED_WORKFLOW_LABEL
}

/**
 * Whether a run can be run again: it failed, it belongs to a workflow (even an archived one), and
 * it is not a Sim agent job. The row menu and the details panel both ask this.
 */
export function isRetryableLog(log: {
  status?: string | null
  trigger?: string | null
  workflowId?: string | null
  workflow?: { id?: string } | null
}): boolean {
  return (
    log.status === 'failed' &&
    Boolean(log.workflow?.id || log.workflowId) &&
    log.trigger !== 'mothership'
  )
}

/** Path to a workflow in the editor. */
export function workflowEditorPath(workspaceId: string, workflowId: string): string {
  return `/workspace/${workspaceId}/w/${workflowId}`
}

/** Focus inside these keeps Arrow keys and Enter from moving the selected log or span. */
export const LIST_KEYS_OWNER_SELECTOR =
  '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"]'

export type LogStatus =
  'error' | 'pending' | 'running' | 'redacting' | 'info' | 'cancelled' | 'cancelling'

/**
 * Maps raw status string to LogStatus for display.
 * @param status - Raw status from API
 * @returns Normalized LogStatus value
 */
export function getDisplayStatus(status: string | null | undefined): LogStatus {
  switch (status) {
    case 'running':
      return 'running'
    case 'redacting':
      return 'redacting'
    case 'pending':
      return 'pending'
    case 'cancelling':
      return 'cancelling'
    case 'cancelled':
      return 'cancelled'
    case 'failed':
      return 'error'
    default:
      return 'info'
  }
}

export const STATUS_CONFIG: Record<
  LogStatus,
  {
    label: string
    tone: StatusTone
    /**
     * Whether this status is a filter option: only the levels `list-logs.ts` filters on, so not
     * intermediary states (cancelling) or Cancelled.
     */
    filterable: boolean
  }
> = {
  error: { label: 'Failed', tone: 'failed', filterable: true },
  pending: { label: 'Pending', tone: 'settled', filterable: true },
  running: { label: 'Running', tone: 'active', filterable: true },
  redacting: { label: 'Redacting', tone: 'settled', filterable: false },
  cancelling: { label: 'Cancelling…', tone: 'settled', filterable: false },
  cancelled: { label: 'Cancelled', tone: 'settled', filterable: false },
  info: { label: 'Completed', tone: 'settled', filterable: true },
}

interface RunStatusTextProps {
  status: LogStatus
  /** Type size; the label inherits it otherwise. */
  className?: string
}

/** A run's status as {@link StatusText}: running in the accent, failed in error ink, the rest muted. */
export function RunStatusText({ status, className }: RunStatusTextProps) {
  const config = STATUS_CONFIG[status]
  return (
    <StatusText tone={config.tone} className={className}>
      {config.label}
    </StatusText>
  )
}

/** Each core trigger's glyph, so a core trigger's word lines up with an integration's brand mark. */
const CORE_TRIGGER_ICONS: Record<CoreTriggerType, ComponentType<SVGProps<SVGSVGElement>>> = {
  manual: Cursor,
  api: Code,
  schedule: Clock,
  chat: MessageSquareText,
  webhook: Webhook,
  mcp: Server,
  copilot: Blimp,
  mothership: Blimp,
  workflow: Workflow,
  custom_block: Box,
  test: Play,
}

/** A trigger's 16px mark: a core trigger's glyph, or an integration trigger's brand mark. */
export function getTriggerIcon(
  trigger: string
): ComponentType<SVGProps<SVGSVGElement>> | undefined {
  return isCoreTrigger(trigger) ? CORE_TRIGGER_ICONS[trigger] : getBlockDisplay(trigger)?.icon
}

interface TriggerLabelProps {
  trigger: string
  /** Type size; the label inherits it otherwise. */
  className?: string
}

/**
 * What started a run, in muted text, led by a 16px mark: an integration trigger's brand mark,
 * or a core trigger's glyph (a pointer for manual, a clock for schedule, …).
 */
export function TriggerLabel({ trigger, className }: TriggerLabelProps) {
  const metadata = getIntegrationMetadata(trigger)
  const IconComponent = getTriggerIcon(trigger)

  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-2 whitespace-nowrap text-[var(--text-muted)]',
        className
      )}
    >
      {IconComponent && <IconComponent className='size-4 shrink-0' />}
      <span className='truncate'>{metadata.label}</span>
    </span>
  )
}

function isCoreTrigger(trigger: string): trigger is CoreTriggerType {
  return (CORE_TRIGGER_TYPES as readonly string[]).includes(trigger)
}

/** A summary row's duration string (`"1234ms"`) as milliseconds, or null. */
export function parseDurationMs(duration: string | null): number | null {
  if (!duration) return null
  const ms = Number.parseInt(duration.replace(/[^0-9]/g, ''), 10)
  return Number.isFinite(ms) ? ms : null
}
