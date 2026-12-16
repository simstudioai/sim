import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

export const memberUsageLimitOperations = {
  /**
   * permission-group-exempt: administrators manage organization-funded credit caps independently of workspace capabilities.
   */
  read: defineOrganizationOperation({
    id: 'organization_member_usage_limits.read',
    contentDelivery: 'none',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: [
      'session',
      'personal_api_key',
      'oauth_access_token',
      'organization_delegated',
      'organization_api_key',
    ],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    oauthScope: 'api:read',
    organizationApiKeyScope: 'usage:read',
  }),
  /**
   * permission-group-exempt: administrators set organization-funded credit caps independently of workspace capabilities.
   */
  update: defineOrganizationOperation({
    id: 'organization_member_usage_limits.update',
    contentDelivery: 'none',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: [
      'session',
      'personal_api_key',
      'oauth_access_token',
      'organization_delegated',
      'organization_api_key',
    ],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    oauthScope: 'api:write',
    organizationApiKeyScope: 'usage-limits:write',
  }),
  /**
   * permission-group-exempt: administrators read the organization-funded default credit cap independently of workspace capabilities.
   */
  readDefault: defineOrganizationOperation({
    id: 'organization_default_member_usage_limit.read',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
    oauthScope: 'api:read',
    organizationApiKeyScope: 'usage:read',
  }),
  /**
   * permission-group-exempt: administrators set the organization-funded default credit cap independently of workspace capabilities.
   */
  updateDefault: defineOrganizationOperation({
    id: 'organization_default_member_usage_limit.update',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_api_key'],
    oauthScope: 'api:write',
    organizationApiKeyScope: 'usage-limits:write',
  }),
} as const
