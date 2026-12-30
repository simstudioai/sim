import { Fragment } from 'react'
import { Text } from '@react-email/components'
import { formatDateTime } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'
import { countLabel } from '@/lib/core/utils/count-label'

interface WorkspaceInvitation {
  workspaceId: string
  workspaceName: string
  permission: 'admin' | 'write' | 'read'
}

interface BatchInvitationEmailProps {
  inviterName: string
  organizationName: string
  organizationRole: 'admin' | 'member'
  workspaceInvitations: WorkspaceInvitation[]
  acceptUrl: string
  expiresAt: Date
}

const getPermissionLabel = (permission: string) => {
  switch (permission) {
    case 'admin':
      return 'Admin (full access)'
    case 'write':
      return 'Editor (can edit workflows)'
    case 'read':
      return 'Viewer (read-only access)'
    default:
      return permission
  }
}

const EMPTY_INVITATIONS: WorkspaceInvitation[] = []

export function BatchInvitationEmail({
  inviterName = 'Someone',
  organizationName = 'the team',
  organizationRole = 'member',
  workspaceInvitations = EMPTY_INVITATIONS,
  acceptUrl,
  expiresAt,
}: BatchInvitationEmailProps) {
  const hasWorkspaces = workspaceInvitations.length > 0

  return (
    <EmailLayout
      preview={`You've been invited to join ${organizationName}${hasWorkspaces ? ` and ${countLabel(workspaceInvitations.length, 'workspace')}` : ''}`}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        <EmailStrong>{inviterName}</EmailStrong> invited you to join{' '}
        <EmailStrong>{organizationName}</EmailStrong> on Sim{' '}
        {organizationRole === 'admin'
          ? 'as an admin. You can manage team members, billing, and workspace access.'
          : 'as a member.'}
      </Text>
      {hasWorkspaces && (
        <Text style={baseStyles.paragraph}>
          You&apos;ll have access to:
          {workspaceInvitations.map((ws) => (
            <Fragment key={ws.workspaceId}>
              <br />• {ws.workspaceName}: {getPermissionLabel(ws.permission)}
            </Fragment>
          ))}
        </Text>
      )}
      <EmailButton href={acceptUrl}>Accept invitation</EmailButton>
      <Text style={baseStyles.paragraph}>
        This invitation expires on {formatDateTime(expiresAt, 'UTC')}. If you weren&apos;t expecting
        it, you can ignore this email.
      </Text>
    </EmailLayout>
  )
}

export default BatchInvitationEmail
