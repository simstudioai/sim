import { listMyInvitationsContract, type MyInvitation } from '@/lib/api/contracts/invitations'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listMyInvitations } from '@/lib/invitations/application/list-my-invitations'
import { invitationOperations } from '@/lib/invitations/application/operations'

/**
 * Pending invitations addressed to the session's account — the invitee-facing
 * list behind the workspace switcher's Invitations section. Acceptance is
 * session-bound (email match), so rows deliberately exclude the token. Where
 * email verification is enforced, rows for an unverified email are withheld and
 * only their count is sent.
 */
export const GET = defineInternalJsonRoute({
  contract: listMyInvitationsContract,
  auth: internalSessionAuth,
  operation: invitationOperations.listMine,
  rateLimit: internalRateLimits.none({ reason: 'Authenticated invitee reading their own list' }),
  errorPolicy: {
    ...internalOrchestrationErrorPolicy,
    unhandled: () => internalErrorResponse(500, { error: 'Failed to list invitations' }),
  },
  mapInput: () => ({}),
  useCase: listMyInvitations,
  present: ({ invitations, withheldCount }) => ({
    invitations: invitations.map(
      (inv) =>
        ({
          id: inv.id,
          kind: inv.kind,
          email: inv.email,
          organizationId: inv.organizationId,
          organizationName: inv.organizationName,
          membershipIntent: inv.membershipIntent,
          role: inv.role,
          status: inv.status,
          expiresAt: inv.expiresAt.toISOString(),
          createdAt: inv.createdAt.toISOString(),
          inviterName: inv.inviterName,
          inviterEmail: inv.inviterEmail,
          grants: inv.grants.map((grant) => ({
            workspaceId: grant.workspaceId,
            workspaceName: grant.workspaceName,
            workspaceLogoUrl: grant.workspaceLogoUrl,
            permission: grant.permission,
          })),
          joinPreview: inv.joinPreview,
        }) satisfies MyInvitation
    ),
    withheldCount,
  }),
})
