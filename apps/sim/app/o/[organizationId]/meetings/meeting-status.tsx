import { Badge } from '@sim/emcn'
import type { Meeting } from '@/lib/api/contracts/meetings'

const STATUS = {
  recording: { variant: 'red', dot: true, label: 'Recording' },
  paused: { variant: 'orange', dot: true, label: 'Paused' },
  saving: { variant: 'gray', dot: true, label: 'Saving transcript' },
  processing: { variant: 'amber', dot: true, label: 'Summarizing' },
  failed: { variant: 'red', dot: false, label: 'Summary failed' },
} as const

interface MeetingStatusProps {
  /** `saving`: this Mac stopped recording the meeting and is still uploading it. */
  status: Meeting['status'] | 'saving'
}

/** What a meeting is waiting for; nothing once it is ready. */
export function MeetingStatus({ status }: MeetingStatusProps) {
  if (status === 'ready') return null
  const { variant, dot, label } = STATUS[status]
  return (
    <Badge variant={variant} dot={dot} className='shrink-0 whitespace-nowrap'>
      {label}
    </Badge>
  )
}
