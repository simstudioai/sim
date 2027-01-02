import type { Meeting } from '@/lib/api/contracts/meetings'
import {
  StatusText,
  type StatusTone,
} from '@/app/workspace/[workspaceId]/components/resource/components/status-text'

/**
 * Each state's tone, as a run's status is on Logs: work in progress in the accent, a live
 * recording or a failure in error ink, a pause or an upload in muted ink.
 */
const STATUS: Record<
  Exclude<MeetingStatusProps['status'], 'ready'>,
  { tone: StatusTone; label: string }
> = {
  recording: { tone: 'failed', label: 'Recording' },
  paused: { tone: 'settled', label: 'Paused' },
  saving: { tone: 'settled', label: 'Saving transcript' },
  processing: { tone: 'active', label: 'Summarizing' },
  failed: { tone: 'failed', label: 'Summary failed' },
}

interface MeetingStatusProps {
  /** `saving`: this Mac stopped recording the meeting and is still uploading it. */
  status: Meeting['status'] | 'saving'
}

/** What a meeting is waiting for; nothing once it is ready. */
export function MeetingStatus({ status }: MeetingStatusProps) {
  if (status === 'ready') return null
  const { tone, label } = STATUS[status]
  return <StatusText tone={tone}>{label}</StatusText>
}
