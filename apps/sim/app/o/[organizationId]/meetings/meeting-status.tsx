import { cn } from '@sim/emcn'
import type { Meeting } from '@/lib/api/contracts/meetings'

/**
 * Coloured text, as a run's status is on Logs: work in progress in the accent, a live recording
 * or a failure in error ink, a pause in warning ink, an upload in muted ink.
 */
const STATUS = {
  recording: { textClass: 'text-[var(--text-error)]', label: 'Recording' },
  paused: { textClass: 'text-[var(--warning)]', label: 'Paused' },
  saving: { textClass: 'text-[var(--text-muted)]', label: 'Saving transcript' },
  processing: { textClass: 'text-[var(--brand-accent)]', label: 'Summarizing' },
  failed: { textClass: 'text-[var(--text-error)]', label: 'Summary failed' },
} as const

interface MeetingStatusProps {
  /** `saving`: this Mac stopped recording the meeting and is still uploading it. */
  status: Meeting['status'] | 'saving'
}

/** What a meeting is waiting for; nothing once it is ready. */
export function MeetingStatus({ status }: MeetingStatusProps) {
  if (status === 'ready') return null
  const { textClass, label } = STATUS[status]
  return <span className={cn('shrink-0 text-sm whitespace-nowrap', textClass)}>{label}</span>
}
