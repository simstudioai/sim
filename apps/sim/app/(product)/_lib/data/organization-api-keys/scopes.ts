import {
  ORGANIZATION_API_KEY_SCOPES,
  type OrganizationApiKeyScopeValue,
} from '@/lib/api/contracts/api-keys'

const SCOPE_LABELS: Record<OrganizationApiKeyScopeValue, string> = {
  'org-members:read': 'Read organization members',
  'workspaces:create': 'Create workspaces',
  'workspace-members:write': 'Manage workspace members',
  'usage:read': 'Read usage',
}

/** Every grant an organization API key may hold, in the order the create dialog offers them. */
export const ORGANIZATION_API_KEY_SCOPE_OPTIONS = ORGANIZATION_API_KEY_SCOPES.map((scope) => ({
  value: scope,
  label: SCOPE_LABELS[scope],
}))

export function organizationApiKeyScopeLabel(scope: OrganizationApiKeyScopeValue): string {
  return SCOPE_LABELS[scope]
}
