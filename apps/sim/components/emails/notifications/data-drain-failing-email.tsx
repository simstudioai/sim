import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface DataDrainFailingEmailProps {
  organizationName: string
  drainName: string
  /** The drain's settings page, which shows why each run failed. */
  drainLink: string
}

/** Sent to an organization's owners and admins when one of its data drains keeps failing. */
export function DataDrainFailingEmail({
  organizationName,
  drainName,
  drainLink,
}: DataDrainFailingEmailProps) {
  return (
    <EmailLayout
      preview={`A data drain is failing for ${organizationName}`}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        The data drain <EmailStrong>{drainName}</EmailStrong> for{' '}
        <EmailStrong>{organizationName}</EmailStrong> failed several times in a row, so new records
        may not be reaching its destination.
      </Text>
      <Text style={baseStyles.paragraph}>
        Sim keeps trying on the drain's schedule and continues where it stopped once a run succeeds.
        Records your retention settings delete before then are not exported.
      </Text>
      <EmailButton href={drainLink}>Open data drain</EmailButton>
    </EmailLayout>
  )
}
