import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'

export const workspaceBudgetOperations = {
  /**
   * permission-group-exempt: administrators read organization-funded workspace credit budgets independently of workspace capabilities.
   */
  read: defineOrganizationOperation({
    id: 'organization_workspace_budgets.read',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
    oauthScope: 'api:read',
    organizationApiKeyScope: 'usage:read',
  }),
  /**
   * permission-group-exempt: administrators set organization-funded workspace credit budgets independently of workspace capabilities.
   */
  update: defineOrganizationOperation({
    id: 'organization_workspace_budgets.update',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
    oauthScope: 'api:write',
    organizationApiKeyScope: 'usage-limits:write',
  }),
  /**
   * permission-group-exempt: every workspace member may see the credit budget their runs answer to.
   */
  readForWorkspace: defineWorkspaceOperation({
    id: 'workspace_budgets.read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'none',
    oauthScope: 'api:read',
    organizationApiKeyScope: 'usage:read',
    principalKinds: [
      'session',
      'personal_api_key',
      'oauth_access_token',
      'workspace_api_key',
      'organization_api_key',
    ],
  }),
} as const
