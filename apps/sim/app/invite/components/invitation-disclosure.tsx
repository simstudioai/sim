import { AuthResourceIdentity, AuthResourceRow } from '@sim/auth-ui'
import type { InvitationDetails, MyInvitation } from '@/lib/api/contracts/invitations'
import { getInvitationErrorMessage } from '@/lib/invitations/error-messages'
import { InvitationWorkspaceAccess } from '@/app/invite/components/invitation-workspace-access'

const BLOCKED_FALLBACK_MESSAGE =
  "You can't join this organization yet. Ask the person who invited you."

interface InvitationDisclosureProps {
  invitation: InvitationDetails
  joinPreview: MyInvitation['joinPreview']
  showWorkspaceAccess?: boolean
  appearance?: 'app' | 'auth'
}

export function InvitationDisclosure({
  invitation,
  joinPreview,
  showWorkspaceAccess = true,
  appearance = 'app',
}: InvitationDisclosureProps) {
  const auth = appearance === 'auth'
  const outcome =
    joinPreview?.outcome ?? (invitation.membershipIntent === 'external' ? 'external' : null)
  const organizationName =
    joinPreview?.organizationName ??
    (invitation.kind === 'organization' ? invitation.organizationName : null) ??
    "the workspace's organization"

  return (
    <div
      className={
        auth
          ? 'au:space-y-3 au:text-left au:text-[var(--auth-primary)] au:text-control'
          : 'space-y-3 text-left text-sm text-[var(--text-primary)]'
      }
    >
      {outcome === 'will-join' && (
        <>
          <p>
            You'll join{' '}
            <strong className={auth ? 'au:font-medium' : 'font-medium'}>{organizationName}</strong>{' '}
            as{' '}
            <strong className={auth ? 'au:font-medium' : 'font-medium'}>{invitation.role}</strong>.
            This uses one seat.
          </p>
          {joinPreview && joinPreview.workspaceIdsToMove.length > 0 ? (
            <div>
              <p>
                Your personal workspaces, including archived ones, move into the organization, where
                its admins can manage them:
              </p>
              <ul
                className={auth ? 'au:mt-2 au:list-none' : 'mt-1 list-disc space-y-1 pl-5'}
                aria-label='Workspaces moving into the organization'
              >
                {joinPreview.workspaceIdsToMove.map((id, index) => (
                  <li key={id} className={auth ? 'au:break-words' : 'break-words'}>
                    {auth ? (
                      <AuthResourceRow
                        icon={
                          <AuthResourceIdentity
                            initial={(joinPreview.workspacesToMove[index] || 'W')
                              .slice(0, 1)
                              .toUpperCase()}
                          />
                        }
                        title={joinPreview.workspacesToMove[index] || 'Unnamed workspace'}
                      />
                    ) : (
                      joinPreview.workspacesToMove[index] || 'Unnamed workspace'
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p>None of your workspaces move.</p>
          )}
        </>
      )}
      {outcome === 'already-member' && (
        <p>
          You're already a member. Your role stays the same, no seat is used, and none of your
          workspaces move.
        </p>
      )}
      {outcome === 'blocked' && (
        <p>
          {joinPreview?.blockedReason
            ? getInvitationErrorMessage(joinPreview.blockedReason, BLOCKED_FALLBACK_MESSAGE)
            : BLOCKED_FALLBACK_MESSAGE}
        </p>
      )}
      {outcome === null && (
        <p>Couldn't load what this invitation changes. Refresh to review it before accepting.</p>
      )}
      {showWorkspaceAccess && invitation.grants.length > 0 && (
        <div className={auth ? 'au:space-y-2' : 'space-y-2'}>
          <p
            className={
              auth
                ? 'au:text-[var(--auth-secondary)] au:text-caption'
                : 'text-caption text-[var(--text-muted)]'
            }
          >
            Workspace access
          </p>
          <InvitationWorkspaceAccess grants={invitation.grants} appearance={appearance} />
        </div>
      )}
    </div>
  )
}
