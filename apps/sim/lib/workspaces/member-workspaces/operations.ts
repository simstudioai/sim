import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

/** What organization administrators may do with the workspaces departed members left. */
export const retiredWorkspaceOperations = {
  // permission-group-exempt: organization administrators manage departed members' workspaces, outside any workspace group
  transfer: defineOrganizationOperation({
    id: 'organization.retired_workspaces.transfer',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
  // permission-group-exempt: organization administrators manage departed members' workspaces, outside any workspace group
  delete: defineOrganizationOperation({
    id: 'organization.retired_workspaces.delete',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
  // permission-group-exempt: organization administrators review what departed members left, outside any workspace group
  readReport: defineOrganizationOperation({
    id: 'organization.retired_workspaces.report.read',
    contentDelivery: 'none',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: [
      'session',
      'personal_api_key',
      'oauth_access_token',
      'organization_api_key',
      'organization_delegated',
    ],
    oauthScope: 'api:read',
    organizationApiKeyScope: 'retired-workspaces:read',
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
  }),
  // permission-group-exempt: organization administrators move what departed members left, outside any workspace group
  moveItems: defineOrganizationOperation({
    id: 'organization.retired_workspaces.items.move',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
    oauthScope: 'api:write',
    organizationApiKeyScope: 'retired-workspaces:write',
  }),
} as const
