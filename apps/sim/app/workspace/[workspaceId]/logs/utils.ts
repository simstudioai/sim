import React from 'react'
import { cn, formatChartLatency } from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import { format } from 'date-fns'
import { getIntegrationMetadata } from '@/lib/logs/get-trigger-options'
import { DELETED_WORKFLOW_LABEL } from '@/lib/workflows/labels'
import { getBlockDisplay } from '@/blocks/display'
import { CORE_TRIGGER_TYPES } from '@/stores/logs/filters/types'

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
  if (log.trigger === 'mothership') return log.jobTitle || 'Untitled Job'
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
    /** Whether this status appears as a filter option. Intermediary states (e.g. cancelling) are excluded. */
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
    color: 'var(--brand-accent)',
    textClass: 'text-[var(--brand-accent)]',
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
    filterable: true,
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

interface TriggerLabelProps {
  trigger: string
  /** Type size; the label inherits it otherwise. */
  className?: string
}

/**
 * What started a run, in muted text: an integration trigger leads with its 16px brand mark,
 * a core trigger (manual, API, schedule, …) is the word alone.
 */
export function TriggerLabel({ trigger, className }: TriggerLabelProps) {
  const metadata = getIntegrationMetadata(trigger)
  const isIntegration = !(CORE_TRIGGER_TYPES as readonly string[]).includes(trigger)
  const IconComponent = isIntegration ? getBlockDisplay(trigger)?.icon : undefined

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

export const formatDate = (dateString: string) => {
  const date = new Date(dateString)
  return {
    full: date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
    time: date.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
    formatted: format(date, 'HH:mm:ss'),
    compact: format(date, 'MMM d HH:mm:ss'),
    compactDate: format(date, 'MMM d'),
    compactTime: format(date, 'h:mm a'),
    relative: formatRelativeTime(dateString),
  }
}
