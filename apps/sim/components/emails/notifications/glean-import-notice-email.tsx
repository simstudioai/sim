import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface GleanImportNoticeEmailProps {
  kind: 'reminder' | 'registration_rejected'
  organizationName: string
  link: string
}

/** Asks a member to import their Glean content, or an admin to mend the Glean connection. */
export function GleanImportNoticeEmail({
  kind,
  organizationName,
  link,
}: GleanImportNoticeEmailProps) {
  if (kind === 'reminder') {
    return (
      <EmailLayout preview='Bring your Glean content into Sim' showUnsubscribe={false}>
        <Text style={baseStyles.paragraph}>
          <EmailStrong>{organizationName}</EmailStrong> lets you bring what you have in Glean into
          Sim. Import your meeting notes and documents once, and Sim keeps them up to date.
        </Text>
        <EmailButton href={link}>Open Sim</EmailButton>
      </EmailLayout>
    )
  }
  return (
    <EmailLayout preview='Importing from Glean is turned off' showUnsubscribe={false}>
      <Text style={baseStyles.paragraph}>
        Glean no longer accepts the connection that <EmailStrong>{organizationName}</EmailStrong>{' '}
        set up for Sim, so importing from Glean is turned off for everyone. Check the OAuth client
        your Glean admin made for Sim. If its ID or secret changed, remove the Glean connection in
        Sim and set it up again. Then turn importing back on. What was already imported stays.
      </Text>
      <EmailButton href={link}>Open settings</EmailButton>
    </EmailLayout>
  )
}
