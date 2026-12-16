import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

export const organizationOperations = {
  /**
   * permission-group-exempt: membership discovery has no resource capability; credential policy is rechecked for each organization.
   */
  list: defineOrganizationOperation({
    id: 'organizations.list',
    minimumRole: 'member',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:read',
  }),
  /**
   * permission-group-exempt: organization metadata is available to its members independently of its member directory.
   */
  read: defineOrganizationOperation({
    id: 'organizations.read',
    minimumRole: 'member',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:read',
  }),
  /**
   * permission-group-exempt: this is a member's own view of their organization; each capability it reports is resolved from the same permission config rather than gating the read.
   */
  readSurface: defineOrganizationOperation({
    id: 'organizations.surface.read',
    minimumRole: 'member',
    capability: 'none',
    principalKinds: ['session'],
  }),
  /**
   * permission-group-exempt: administrators must be able to discover workspaces they govern.
   */
  listWorkspaces: defineOrganizationOperation({
    id: 'organizations.workspaces.list',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:read',
  }),
  /**
   * permission-group-exempt: the inactive workspace report is an administrator's organization setting, governed by role.
   */
  readInactiveWorkspaceReport: defineOrganizationOperation({
    id: 'organizations.inactive_workspace_report.read',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
  /**
   * permission-group-exempt: the inactive workspace report is an administrator's organization setting, governed by role.
   */
  setInactiveWorkspaceReport: defineOrganizationOperation({
    id: 'organizations.inactive_workspace_report.set',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
  /**
   * permission-group-exempt: administrators create workspaces on the organization's behalf; `workspace.create` governs members creating their own.
   */
  createWorkspace: defineOrganizationOperation({
    id: 'organizations.workspaces.create',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
    oauthScope: 'api:write',
    organizationApiKeyScope: 'workspaces:create',
  }),
  /**
   * permission-group-exempt: the application enforces organization.member_directory for ordinary members; administrators retain access to member and seat administration.
   */
  listMembers: defineOrganizationOperation({
    id: 'organizations.members.list',
    minimumRole: 'member',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
    oauthScope: 'api:read',
    organizationApiKeyScope: 'org-members:read',
  }),
  /**
   * permission-group-exempt: organization administrators manage member roles independently of member-directory visibility.
   */
  updateMember: defineOrganizationOperation({
    id: 'organizations.members.update',
    contentDelivery: 'none',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    oauthScope: 'api:write',
  }),
  /**
   * permission-group-exempt: the application allows administrators to remove members and members to leave their own organization.
   */
  removeMember: defineOrganizationOperation({
    id: 'organizations.members.remove',
    contentDelivery: 'none',
    minimumRole: 'member',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    oauthScope: 'api:write',
  }),
  /**
   * permission-group-exempt: only the organization's owner hands it to another member, and may leave in the same request; no group governs the owner's own role.
   */
  transferOwnership: defineOrganizationOperation({
    id: 'organizations.ownership.transfer',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
  /**
   * permission-group-exempt: the application allows administrators to preview any member's removal and members to preview leaving.
   */
  previewMemberRemoval: defineOrganizationOperation({
    id: 'organizations.members.removal_impact.read',
    contentDelivery: 'none',
    minimumRole: 'member',
    capability: 'none',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
  }),
  /**
   * permission-group-exempt: administrators can inspect existing invitations even when new invitations are disabled.
   */
  listInvitations: defineOrganizationOperation({
    id: 'organizations.invitations.list',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:read',
  }),
  /**
   * permission-group-exempt: inspecting an invitation does not admit a new member.
   */
  readInvitation: defineOrganizationOperation({
    id: 'organizations.invitations.read',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:read',
  }),
  /**
   * permission-group-exempt: administrators can inspect existing invitation grants when invitations are disabled.
   */
  listInvitationWorkspaces: defineOrganizationOperation({
    id: 'organizations.invitations.workspaces.list',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    oauthScope: 'api:read',
  }),
  createInvitation: defineOrganizationOperation({
    id: 'organizations.invitations.create',
    contentDelivery: 'none',
    minimumRole: 'admin',
    capability: 'invitations.send',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    oauthScope: 'api:write',
  }),
} as const

export const organizationSettingsOperations = {
  /** permission-group-exempt: organization members may read their organization's identity. */
  read: defineOrganizationOperation({
    id: 'organization.settings.read',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'none',
  }),
  /** permission-group-exempt: organization administrators manage its identity. */
  update: defineOrganizationOperation({
    id: 'organization.settings.update',
    contentDelivery: 'none',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'none',
  }),
} as const

const securityPolicy = {
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_delegated'],
  delegationAudience: 'sim:settings',
  delegatedServices: ['copilot'],
  /** permission-group-exempt: organization domain security is governed by membership, admin role and Enterprise entitlement. */
  capability: 'none',
} as const
export const organizationSecurityOperations = {
  // permission-group-exempt: organization domain security is governed by membership, admin role and Enterprise entitlement.
  listDomains: defineOrganizationOperation({
    oauthScope: 'api:read',
    id: 'organizations.domains.list',
    contentDelivery: 'none',
    minimumRole: 'member',
    ...securityPolicy,
    capability: 'none',
  }),
  // permission-group-exempt: organization domain security is governed by membership, admin role and Enterprise entitlement.
  addDomain: defineOrganizationOperation({
    oauthScope: 'api:write',
    id: 'organizations.domains.add',
    contentDelivery: 'none',
    minimumRole: 'admin',
    ...securityPolicy,
    capability: 'none',
  }),
  // permission-group-exempt: organization domain security is governed by membership, admin role and Enterprise entitlement.
  verifyDomain: defineOrganizationOperation({
    oauthScope: 'api:write',
    id: 'organizations.domains.verify',
    contentDelivery: 'none',
    minimumRole: 'admin',
    ...securityPolicy,
    capability: 'none',
  }),
  // permission-group-exempt: organization domain security is governed by membership, admin role and Enterprise entitlement.
  removeDomain: defineOrganizationOperation({
    oauthScope: 'api:write',
    id: 'organizations.domains.remove',
    contentDelivery: 'none',
    minimumRole: 'admin',
    ...securityPolicy,
    capability: 'none',
  }),
  // permission-group-exempt: organization domain security is governed by membership, admin role and Enterprise entitlement.
  revokeSessions: defineOrganizationOperation({
    id: 'organizations.sessions.revoke',
    minimumRole: 'admin',
    principalKinds: ['session'],
    /** permission-group-exempt: session revocation requires current administrator session and Enterprise entitlement. */
    capability: 'none',
  }),
  // permission-group-exempt: reading the organization's sign-in policy is governed by membership.
  readTwoFactorPolicy: defineOrganizationOperation({
    id: 'organizations.two_factor_policy.read',
    oauthScope: 'api:read',
    minimumRole: 'member',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'none',
  }),
  /**
   * A browser session only: turning the requirement on signs members out, and the caller must
   * prove they have two-factor themselves so they cannot lock their own sign-in out.
   */
  // permission-group-exempt: the sign-in policy requires a current administrator session and Enterprise entitlement.
  setTwoFactorPolicy: defineOrganizationOperation({
    id: 'organizations.two_factor_policy.set',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const
