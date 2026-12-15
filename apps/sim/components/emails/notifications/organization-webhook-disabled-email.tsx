import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailLayout, EmailStrong } from '@/components/emails/components'

interface OrganizationWebhookDisabledEmailProps {
  recipientName?: string
  organizationName: string
  /** The endpoint's description, or its host when it has none. */
  endpointLabel: string
}

/** Sent to an organization's owners and admins when Sim turns off an endpoint that kept failing. */
export function OrganizationWebhookDisabledEmail({
  recipientName,
  organizationName,
  endpointLabel,
}: OrganizationWebhookDisabledEmailProps) {
  return (
    <EmailLayout
      preview={`Sim turned off a webhook endpoint for ${organizationName}`}
      recipientName={recipientName}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        Sim turned off the webhook endpoint <EmailStrong>{endpointLabel}</EmailStrong> for{' '}
        <EmailStrong>{organizationName}</EmailStrong> because every delivery to it failed for 72
        hours. Events are no longer sent to it.
      </Text>
      <Text style={baseStyles.paragraph}>
        Fix the endpoint, then turn it back on through the API to resume deliveries.
      </Text>
    </EmailLayout>
  )
}
