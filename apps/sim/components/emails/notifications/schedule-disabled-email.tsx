import { Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'
import {
  SCHEDULE_DISABLE_REASON_COPY,
  type ScheduleDisableReason,
} from '@/lib/workflows/schedules/disable-reasons'

interface ScheduleDisabledEmailProps {
  recipientName?: string
  /** Workflow name. Absent when the source row could not be read. */
  resourceName?: string
  reason: ScheduleDisableReason
  /** Consecutive failures at disable time. Rendered only for `consecutive_failures`. */
  failedCount?: number
  /** Deep link to the workflow. Absent when the workspace is unknown. */
  manageLink?: string
}

/**
 * Sent when Sim turns a schedule off on its own — either after repeated
 * failures or on a terminal error that cannot resolve itself.
 */
export function ScheduleDisabledEmail({
  recipientName,
  resourceName,
  reason,
  failedCount,
  manageLink,
}: ScheduleDisabledEmailProps) {
  const resourceLabel = resourceName ?? 'a scheduled workflow'
  const reasonCopy =
    reason === 'consecutive_failures' && failedCount
      ? `It failed ${formatCount(failedCount)} times in a row.`
      : SCHEDULE_DISABLE_REASON_COPY[reason]
  const previewText = `Sim turned off the schedule for ${resourceLabel}`

  return (
    <EmailLayout preview={previewText} recipientName={recipientName} showUnsubscribe={true}>
      <Text style={baseStyles.paragraph}>
        Sim turned off the schedule for{' '}
        {resourceName ? <EmailStrong>{resourceName}</EmailStrong> : resourceLabel}. It won&apos;t
        run again until you fix the problem and turn it back on.
      </Text>
      <Text style={baseStyles.paragraph}>Reason: {reasonCopy}</Text>
      {manageLink ? <EmailButton href={manageLink}>Open workflow</EmailButton> : null}
    </EmailLayout>
  )
}

export default ScheduleDisabledEmail
