import {
  ORGANIZATION_API_KEY_SCOPES,
  type OrganizationApiKeyScope,
} from '@sim/db/organization-api-key-scopes'

const SCOPE_LABELS: Record<OrganizationApiKeyScope, string> = {
  'org-members:read': 'Read organization members',
  'workspaces:create': 'Create workspaces',
  'workspace-members:write': 'Manage workspace members',
  'usage:read': 'Read usage',
  'access-requests:create': 'File access requests for members',
  'access-requests:review': 'Review access requests',
  'webhooks:manage': 'Manage webhooks',
}

/** Every grant an organization API key may hold, in the order the create dialog offers them. */
export const ORGANIZATION_API_KEY_SCOPE_OPTIONS = ORGANIZATION_API_KEY_SCOPES.map((scope) => ({
  value: scope,
  label: SCOPE_LABELS[scope],
}))

export function organizationApiKeyScopeLabel(scope: OrganizationApiKeyScope): string {
  return SCOPE_LABELS[scope]
}
