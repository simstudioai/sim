import { defineOperation } from '@/lib/core/application/operation'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'

export const invitationOperations = {
  sendBatch: defineOperation({
    id: 'invitations.send_batch',
    capability: 'invitations.workspace',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:write',
  }),
  resend: defineOperation({
    id: 'invitations.resend',
    capability: 'invitations.send',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:write',
  }),
  /**
   * permission-group-exempt: withdrawing access remains available when sending invitations is disabled.
   */
  revoke: defineOperation({
    id: 'invitations.revoke',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:write',
  }),
  /**
   * permission-group-exempt: an invitee reads what was sent to their own address, not a resource a group governs.
   */
  listMine: defineOperation({
    id: 'invitations.mine.list',
    capability: 'none',
    principalKinds: ['session'],
  }),
} as const

/** Authority branches are fixed; invitation admission capabilities are checked after authority. */
export const invitationAuthorityOperations = {
  /**
   * permission-group-exempt: resend checks the admission organization and every grant; revoke needs no send capability.
   */
  organization: defineOrganizationOperation({
    id: 'invitations.organization.authorize',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:write',
  }),
  /**
   * permission-group-exempt: this branch checks authority and credential policy; sending separately checks every admission scope.
   */
  workspace: defineWorkspaceOperation({
    id: 'invitations.workspace.authorize',
    minimumRole: 'admin',
    workspaceApiKey: 'deny',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:write',
  }),
} as const

/**
 * One workspace's invitations. Direct callers and a Chat caller delegated by the
 * same user share it, so both pass the same role and capability checks.
 */
export const workspaceInvitationOperations = {
  sendBatch: defineWorkspaceOperation({
    id: 'workspace_invitations.send_batch',
    minimumRole: 'admin',
    capability: 'invitations.workspace',
    contentDelivery: 'none',
    workspaceApiKey: 'deny',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'delegated'],
    delegatedServices: ['copilot'],
    oauthScope: 'api:write',
  }),
} as const
