import React, { type ComponentType, type SVGProps } from 'react'
import { cn, formatChartLatency } from '@sim/emcn'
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
import { formatRelativeTime } from '@sim/utils/formatting'
import { format } from 'date-fns'
import { getIntegrationMetadata } from '@/lib/logs/get-trigger-options'
import { DELETED_WORKFLOW_LABEL } from '@/lib/workflows/labels'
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
 * "Deleted Workflow" while still linking somewhere.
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

/** Path to a workflow in the editor. */
export function workflowEditorPath(workspaceId: string, workflowId: string): string {
  return `/workspace/${workspaceId}/w/${workflowId}`
}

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
    /** The status's ink, for the filter option's dot. */
    color: string
    /** The same ink as a text class, for the status label. */
    textClass: string
    /**
     * Whether this status is a filter option: only the levels `list-logs.ts` filters on, so not
     * intermediary states (cancelling) or Cancelled.
     */
    filterable: boolean
  }
> = {
  error: {
    label: 'Failed',
    color: 'var(--text-error)',
    textClass: 'text-[var(--text-error)]',
    filterable: true,
  },
  pending: {
    label: 'Pending',
    color: 'var(--warning)',
    textClass: 'text-[var(--warning)]',
    filterable: true,
  },
  running: {
    label: 'Running',
    color: 'var(--brand-blue)',
    textClass: 'text-[var(--brand-blue)]',
    filterable: true,
  },
  redacting: {
    label: 'Redacting',
    color: 'var(--text-muted)',
    textClass: 'text-[var(--text-muted)]',
    filterable: false,
  },
  cancelling: {
    label: 'Cancelling…',
    color: 'var(--text-muted)',
    textClass: 'text-[var(--text-muted)]',
    filterable: false,
  },
  cancelled: {
    label: 'Cancelled',
    color: 'var(--text-muted)',
    textClass: 'text-[var(--text-muted)]',
    filterable: false,
  },
  info: {
    label: 'Completed',
    color: 'var(--text-muted)',
    textClass: 'text-[var(--text-muted)]',
    filterable: true,
  },
}

interface RunStatusTextProps {
  status: LogStatus
  /** Type size; the label inherits it otherwise. */
  className?: string
}

/**
 * A run's status as coloured text, never a badge: running in the accent, failed in error ink,
 * pending in warning ink, and everything settled in muted ink so the exceptions stand out.
 */
export function RunStatusText({ status, className }: RunStatusTextProps) {
  const config = STATUS_CONFIG[status]
  return React.createElement(
    'span',
    { className: cn('truncate whitespace-nowrap', config.textClass, className) },
    config.label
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
  const IconComponent = isCoreTrigger(trigger)
    ? CORE_TRIGGER_ICONS[trigger]
    : getBlockDisplay(trigger)?.icon

  return React.createElement(
    'span',
    {
      className: cn(
        'inline-flex min-w-0 items-center gap-2 whitespace-nowrap text-[var(--text-muted)]',
        className
      ),
    },
    IconComponent ? React.createElement(IconComponent, { className: 'size-4 shrink-0' }) : null,
    React.createElement('span', { className: 'truncate' }, metadata.label)
  )
}

function isCoreTrigger(trigger: string): trigger is CoreTriggerType {
  return (CORE_TRIGGER_TYPES as readonly string[]).includes(trigger)
}

interface LogWithDuration {
  totalDurationMs?: number | string
  duration?: number | string
}

/**
 * Parse duration from various log data formats.
 * Handles both numeric and string duration values.
 * @param log - Log object containing duration information
 * @returns Duration in milliseconds or null if not available
 */
export function parseDuration(log: LogWithDuration): number | null {
  let durationCandidate: number | null = null

  if (typeof log.totalDurationMs === 'number') {
    durationCandidate = log.totalDurationMs
  } else if (typeof log.duration === 'number') {
    durationCandidate = log.duration
  } else if (typeof log.totalDurationMs === 'string') {
    durationCandidate = Number.parseInt(String(log.totalDurationMs).replace(/[^0-9]/g, ''), 10)
  } else if (typeof log.duration === 'string') {
    durationCandidate = Number.parseInt(String(log.duration).replace(/[^0-9]/g, ''), 10)
  }

  return Number.isFinite(durationCandidate) ? durationCandidate : null
}

/**
 * Format latency value for display in dashboard UI.
 *
 * Delegates so the axis ticks and the surrounding table can never disagree about
 * what a duration reads as.
 *
 * @param ms - Latency in milliseconds (number)
 * @returns Formatted latency string
 */
export function formatLatency(ms: number): string {
  return formatChartLatency(ms)
}

/** A log time as the compact `MMM d HH:mm:ss` stamp and as a relative time. */
export const formatDate = (dateString: string) => ({
  compact: format(new Date(dateString), 'MMM d HH:mm:ss'),
  relative: formatRelativeTime(dateString),
})
