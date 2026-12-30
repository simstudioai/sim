import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'

/** `invitation-decided` goes to a workspace admin whose invitation needed an organization admin's approval. */
export type PermissionAccessRequestEmailKind =
  'created' | 'decided' | 'approved-with-change' | 'filed-decided' | 'invitation-decided'

interface PermissionAccessRequestEmailProps {
  kind: PermissionAccessRequestEmailKind
  requestLink: string
}

const PREVIEWS: Record<PermissionAccessRequestEmailKind, string> = {
  created: 'An access request needs your review on Sim',
  decided: 'Your access request was updated on Sim',
  'approved-with-change': 'Your request was approved with a change',
  'filed-decided': 'An access request you filed was updated on Sim',
  'invitation-decided': 'An organization admin reviewed your invitation on Sim',
}

const BODIES: Record<PermissionAccessRequestEmailKind, string> = {
  created: 'An access request is waiting for review in an organization you administer on Sim.',
  decided: 'Your access request on Sim was updated. Sign in to see its status.',
  'approved-with-change': 'Your request was approved with a change. Sign in to see what you got.',
  'filed-decided':
    'An access request you filed for a member on Sim was updated. Sign in to see its status.',
  'invitation-decided': 'An organization admin reviewed someone you invited to a workspace on Sim.',
}

const BUTTONS: Record<PermissionAccessRequestEmailKind, string> = {
  created: 'Review request',
  decided: 'View request',
  'approved-with-change': 'View request',
  'filed-decided': 'View request',
  'invitation-decided': 'View teammates',
}

/** Request details stay behind authenticated review, including in forwarded messages. */
export function PermissionAccessRequestEmail({
  kind,
  requestLink,
}: PermissionAccessRequestEmailProps) {
  return (
    <EmailLayout preview={PREVIEWS[kind]} showUnsubscribe={false}>
      <Text style={baseStyles.paragraph}>{BODIES[kind]}</Text>
      <EmailButton href={requestLink}>{BUTTONS[kind]}</EmailButton>
    </EmailLayout>
  )
}
