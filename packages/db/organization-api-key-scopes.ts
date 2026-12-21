/**
 * Scopes an organization API key may be granted. Each operation that admits organization keys adds
 * its scope here, so an administrator is never offered a grant that reaches nothing. Dependency-free:
 * the schema, `@sim/auth`, and the browser-reachable API contracts all derive their types from it.
 */
export const ORGANIZATION_API_KEY_SCOPES = [
  'org-members:read',
  'workspaces:create',
  'workspace-members:write',
  'usage:read',
  'usage-limits:write',
  'access-requests:create',
  'access-requests:review',
  'access-grants:read',
  'access-grants:write',
  'webhooks:manage',
  'retired-workspaces:read',
  'retired-workspaces:write',
] as const

export type OrganizationApiKeyScope = (typeof ORGANIZATION_API_KEY_SCOPES)[number]
