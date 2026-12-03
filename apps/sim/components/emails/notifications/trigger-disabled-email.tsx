import { Section, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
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
      ? `It failed ${failedCount.toLocaleString()} times in a row.`
      : WEBHOOK_DISABLE_REASON_COPY[reason]
  const previewText = `Sim turned off the trigger for ${workflowLabel}`

  return (
    <EmailLayout preview={previewText} showUnsubscribe={true}>
      <Text style={baseStyles.greeting}>{recipientName ? `Hi ${recipientName},` : 'Hi,'}</Text>

      <Text style={baseStyles.paragraph}>
        Sim turned off the trigger for {workflowLabel}. The workflow will not run for new events
        until you fix the problem and turn the trigger back on.
      </Text>

      <Section style={baseStyles.infoBox}>
        <Text style={baseStyles.infoBoxTitle}>Reason</Text>
        <Text style={baseStyles.infoBoxList}>{reasonCopy}</Text>
      </Section>

      {manageLink ? <EmailButton href={manageLink}>Open workflow</EmailButton> : null}

      <div style={baseStyles.divider} />

      <Text style={baseStyles.footnote}>
        Sent to workspace admins and the person who owns this workflow.
      </Text>
    </EmailLayout>
  )
}

export default TriggerDisabledEmail
