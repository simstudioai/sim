import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'

interface PermissionAccessRequestEmailProps {
  kind: 'created' | 'decided' | 'filed-decided'
  requestLink: string
}

/** Request details stay behind authenticated review, including in forwarded messages. */
export function PermissionAccessRequestEmail({
  kind,
  requestLink,
}: PermissionAccessRequestEmailProps) {
  const needsReview = kind === 'created'

  return (
    <EmailLayout
      preview={
        needsReview
          ? `An access request needs your review on Sim`
          : kind === 'filed-decided'
            ? `An access request you filed was updated on Sim`
            : `Your access request was updated on Sim`
      }
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        {needsReview
          ? `An access request is waiting for review in an organization you administer on Sim.`
          : kind === 'filed-decided'
            ? `An access request you filed for a member on Sim was updated. Sign in to see its status.`
            : `Your access request on Sim was updated. Sign in to see its status.`}
      </Text>
      <EmailButton href={requestLink}>
        {needsReview ? 'Review request' : 'View request'}
      </EmailButton>
    </EmailLayout>
  )
}
