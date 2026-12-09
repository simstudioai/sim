import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface SubscriptionOfferEmailProps {
  /** Plan name as the recipient sees it, such as "Pro for Teams" or "Enterprise". */
  planName: string
  /** Organization the plan is for, or null when the recipient names it at claim. */
  organizationName: string | null
  /** Set for a sponsored offer: the date the sponsorship ends, already formatted. */
  sponsoredUntil: string | null
  inviteLink: string
  expiresInDays: number
}

export function SubscriptionOfferEmail({
  planName,
  organizationName,
  sponsoredUntil,
  inviteLink,
  expiresInDays,
}: SubscriptionOfferEmailProps) {
  const subject = organizationName ? (
    <>
      the owner of <EmailStrong>{organizationName}</EmailStrong> on the{' '}
      <EmailStrong>{planName}</EmailStrong> plan
    </>
  ) : (
    <>
      the owner of a new organization on the <EmailStrong>{planName}</EmailStrong> plan
    </>
  )
  return (
    <EmailLayout preview={`Your ${planName} plan on Sim is ready to claim`} showUnsubscribe={false}>
      <Text style={baseStyles.paragraph}>
        You were selected as {subject} on Sim.{' '}
        {sponsoredUntil
          ? `The plan is sponsored until ${sponsoredUntil}, so there is nothing to pay. Accept to create the organization and choose which of your workspaces to bring.`
          : 'Accept to create the organization and start its plan. Billing does not begin until you accept.'}
      </Text>
      <EmailButton href={inviteLink}>Review offer</EmailButton>
      <Text style={baseStyles.paragraph}>
        This offer expires in {expiresInDays} days. If you weren&apos;t expecting it, you can ignore
        this email.
      </Text>
    </EmailLayout>
  )
}
