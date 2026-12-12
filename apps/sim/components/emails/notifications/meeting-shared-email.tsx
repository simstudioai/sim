import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface MeetingSharedEmailProps {
  ownerName: string
  meetingTitle: string
  meetingLink: string
}

/** Names the meeting and nothing said in it, which stays behind sign-in. */
export function MeetingSharedEmail({
  ownerName,
  meetingTitle,
  meetingLink,
}: MeetingSharedEmailProps) {
  return (
    <EmailLayout preview='A meeting was shared with you on Sim' showUnsubscribe={false}>
      <Text style={baseStyles.paragraph}>
        <EmailStrong>{ownerName}</EmailStrong> shared the meeting{' '}
        <EmailStrong>{meetingTitle}</EmailStrong> with you on Sim.
      </Text>
      <EmailButton href={meetingLink}>Open meeting</EmailButton>
    </EmailLayout>
  )
}
