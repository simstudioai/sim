import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'

const PUBLIC_API_PRINCIPAL_KINDS = [
  'personal_api_key',
  'oauth_access_token',
  'workspace_api_key',
] as const

export const workspaceOperations = {
  // permission-group-exempt: the public API's own view of the workspaces a key can reach; it answers what that credential already proves, and `disablePublicApi` governs whether the key reaches the surface at all
  listPublic: defineWorkspaceOperation({
    id: 'workspaces.list_public',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'none',
    principalKinds: PUBLIC_API_PRINCIPAL_KINDS,
  }),
  // permission-group-exempt: the same surface as the list, describing one workspace the key already reaches
  readPublicDetail: defineWorkspaceOperation({
    id: 'workspaces.read_public_detail',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'none',
    contentDelivery: 'none',
    principalKinds: [...PUBLIC_API_PRINCIPAL_KINDS, 'delegated'],
    delegatedServices: ['copilot'],
  }),
  // permission-group-exempt: people granted access to a workspace the caller reaches; the use case enforces organization.member_directory for organization admins who only inherit access
  listPublicMembers: defineWorkspaceOperation({
    id: 'workspaces.members.list_public',
    oauthScope: 'api:read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'none',
    contentDelivery: 'none',
    principalKinds: [...PUBLIC_API_PRINCIPAL_KINDS, 'delegated'],
    delegatedServices: ['copilot'],
  }),
} as const

export const workspacePermissionOperations = {
  /** permission-group-exempt: people granted access to the caller's workspace; the use case enforces organization.member_directory for organization admins who only inherit access. */
  read: defineWorkspaceOperation({
    id: 'workspaces.permissions.read',
    minimumRole: 'read',
    workspaceApiKey: 'deny',
    principalKinds: ['session', 'delegated'],
    delegatedServices: ['copilot'],
    capability: 'none',
    contentDelivery: 'none',
  }),
  /** permission-group-exempt: workspace administrators manage existing collaborator roles. */
  update: defineWorkspaceOperation({
    id: 'workspaces.permissions.update',
    minimumRole: 'admin',
    workspaceApiKey: 'deny',
    oauthScope: 'api:write',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'delegated'],
    delegatedServices: ['copilot'],
    capability: 'none',
    contentDelivery: 'none',
  }),
} as const

export const workspaceMemberOperations = {
  /**
   * Sets an organization member's access to one of its workspaces, granting it
   * without an invitation: the organization's authority over its workspaces. A
   * person needs workspace Admin here, and the store refuses anyone but the
   * organization's owners and admins under lock.
   */
  // permission-group-exempt: organization administration of workspace access; the organization admin role is the gate, as for the organization's other member administration
  set: defineWorkspaceOperation({
    id: 'workspaces.members.set',
    minimumRole: 'admin',
    workspaceApiKey: 'deny',
    capability: 'none',
    oauthScope: 'api:write',
    organizationApiKeyScope: 'workspace-members:write',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
  }),
  /** permission-group-exempt: members may leave; workspace administrators and the organization's key may remove existing collaborators. */
  remove: defineWorkspaceOperation({
    id: 'workspaces.members.remove',
    minimumRole: 'read',
    workspaceApiKey: 'deny',
    capability: 'none',
    contentDelivery: 'none',
    oauthScope: 'api:write',
    organizationApiKeyScope: 'workspace-members:write',
    principalKinds: [
      'session',
      'personal_api_key',
      'oauth_access_token',
      'organization_api_key',
      'delegated',
    ],
    delegatedServices: ['copilot'],
  }),
} as const

export const workspaceUpdateOperations = {
  // permission-group-exempt: workspace administration has no module capability; the admin role is the gate, as it was before this operation existed
  update: defineWorkspaceOperation({
    id: 'workspaces.update',
    minimumRole: 'admin',
    capability: 'none',
    workspaceApiKey: 'deny',
    principalKinds: ['session'],
  }),
  // permission-group-exempt: reading the workspace's own name and logo, which every member already sees in the workspace switcher
  readIdentity: defineWorkspaceOperation({
    id: 'workspaces.identity.read',
    minimumRole: 'read',
    capability: 'none',
    contentDelivery: 'none',
    workspaceApiKey: 'deny',
    principalKinds: ['session', 'delegated'],
    delegatedServices: ['copilot'],
  }),
  /**
   * Name and logo only. The personal-key policy stays on
   * {@link workspaceUpdateOperations.update}, which only a signed-in session
   * reaches; this narrower operation is the one Copilot and the public API get.
   *
   * Workspace API keys stay denied: renaming needs Admin, above a workspace
   * key's write ceiling.
   */
  // permission-group-exempt: same admin-role gate as the full workspace update, narrowed to presentation fields
  updateIdentity: defineWorkspaceOperation({
    id: 'workspaces.identity.update',
    minimumRole: 'admin',
    capability: 'none',
    contentDelivery: 'none',
    workspaceApiKey: 'deny',
    oauthScope: 'api:write',
    principalKinds: ['personal_api_key', 'oauth_access_token', 'delegated'],
    delegatedServices: ['copilot'],
  }),
} as const
