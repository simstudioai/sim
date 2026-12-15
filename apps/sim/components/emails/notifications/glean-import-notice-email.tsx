import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface GleanImportNoticeEmailProps {
  kind: 'reminder' | 'registration_rejected'
  organizationName: string
  shutoffAt: Date
  link: string
}

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })

/** Asks a member to import before Glean shuts off, or an admin to mend the Glean connection. */
export function GleanImportNoticeEmail({
  kind,
  organizationName,
  shutoffAt,
  link,
}: GleanImportNoticeEmailProps) {
  const date = dateFormat.format(shutoffAt)
  if (kind === 'reminder') {
    return (
      <EmailLayout preview='Bring your Glean content into Sim' showUnsubscribe={false}>
        <Text style={baseStyles.paragraph}>
          <EmailStrong>{organizationName}</EmailStrong> stops using Glean on{' '}
          <EmailStrong>{date}</EmailStrong>. Import your meeting notes and documents into Sim before
          then. What you have not imported by that day is lost.
        </Text>
        <EmailButton href={link}>Open Sim</EmailButton>
      </EmailLayout>
    )
  }
  return (
    <EmailLayout preview='Importing from Glean is paused' showUnsubscribe={false}>
      <Text style={baseStyles.paragraph}>
        Glean no longer accepts the connection that <EmailStrong>{organizationName}</EmailStrong>{' '}
        set up for Sim, so importing from Glean is paused for everyone. Check the client ID and
        secret in Glean and in Sim, then resume the import. Glean shuts off on{' '}
        <EmailStrong>{date}</EmailStrong>.
      </Text>
      <EmailButton href={link}>Open settings</EmailButton>
    </EmailLayout>
  )
}
