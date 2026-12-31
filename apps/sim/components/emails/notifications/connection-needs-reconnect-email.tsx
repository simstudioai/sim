import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface ConnectionNeedsReconnectEmailProps {
  recipientName?: string
  /** The integration, such as "Google Drive". */
  providerName: string
  /** The connection's own name, when it has one beyond the integration's. */
  connectionName?: string
  reconnectLink: string
}

/** Sent once when a connected account stops working and only its owner reconnecting restores it. */
export function ConnectionNeedsReconnectEmail({
  recipientName,
  providerName,
  connectionName,
  reconnectLink,
}: ConnectionNeedsReconnectEmailProps) {
  return (
    <EmailLayout
      preview={`Reconnect your ${providerName} account on Sim`}
      recipientName={recipientName}
      showUnsubscribe={true}
    >
      <Text style={baseStyles.paragraph}>
        Your <EmailStrong>{providerName}</EmailStrong> connection
        {connectionName ? (
          <>
            , <EmailStrong>{connectionName}</EmailStrong>,
          </>
        ) : null}{' '}
        stopped working. Agents and workflows that use it will fail until you reconnect it.
      </Text>
      <EmailButton href={reconnectLink}>Reconnect</EmailButton>
    </EmailLayout>
  )
}

export default ConnectionNeedsReconnectEmail
