import styles from '@/app/(product)/_components/chat/message/message.module.css'
import { formatClockTime } from '@/app/(product)/_lib/shared/time'

interface MessageTimeProps {
  sentAt: number
  timeZone?: string
}

export function MessageTime({ sentAt, timeZone }: MessageTimeProps) {
  return (
    <time className={styles.time} dateTime={new Date(sentAt).toISOString()}>
      {formatClockTime(sentAt, timeZone)}
    </time>
  )
}
