import { Badge } from '@sim/emcn-legacy'
import type { Meeting } from '@/lib/api/contracts/meetings'

const STATUS = {
  recording: { variant: 'red', dot: true, label: 'Recording' },
  paused: { variant: 'orange', dot: true, label: 'Paused' },
  processing: { variant: 'amber', dot: true, label: 'Summarizing' },
  failed: { variant: 'red', dot: false, label: 'Summary failed' },
} as const

interface MeetingStatusProps {
  status: Meeting['status']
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
