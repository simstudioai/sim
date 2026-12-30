import { Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'
import {
  WEBHOOK_DISABLE_REASON_COPY,
  type WebhookDisableReason,
} from '@/lib/webhooks/polling/disable-reasons'

interface TriggerDisabledEmailProps {
  recipientName?: string
  /** Workflow name. Absent when the workflow could not be read. */
  workflowName?: string
  reason: WebhookDisableReason
  /** Consecutive failures at disable time. Rendered only for `consecutive_failures`. */
  failedCount?: number
  /** Deep link to the workflow. Absent when the workspace is unknown. */
  manageLink?: string
}

/** Sent when Sim turns a polling trigger off on its own. */
export function TriggerDisabledEmail({
  recipientName,
  workflowName,
  reason,
  failedCount,
  manageLink,
}: TriggerDisabledEmailProps) {
  const workflowLabel = workflowName ?? 'a workflow'
  const reasonCopy =
    reason === 'consecutive_failures' && failedCount
      ? `It failed ${formatCount(failedCount)} times in a row.`
      : WEBHOOK_DISABLE_REASON_COPY[reason]
  const previewText = `Sim turned off the trigger for ${workflowLabel}`

  return (
    <EmailLayout preview={previewText} recipientName={recipientName} showUnsubscribe={true}>
      <Text style={baseStyles.paragraph}>
        Sim turned off the trigger for{' '}
        {workflowName ? <EmailStrong>{workflowName}</EmailStrong> : workflowLabel}. The workflow
        won&apos;t run for new events until you fix the problem and turn the trigger back on.
      </Text>
      <Text style={baseStyles.paragraph}>Reason: {reasonCopy}</Text>
      {manageLink ? <EmailButton href={manageLink}>Open workflow</EmailButton> : null}
    </EmailLayout>
  )
}

export default TriggerDisabledEmail
