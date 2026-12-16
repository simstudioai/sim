import {
  ORGANIZATION_API_KEY_SCOPE_VALUES,
  type OrganizationApiKeyScopeValue,
} from '@/lib/api/contracts/api-keys'

const SCOPE_LABELS: Record<OrganizationApiKeyScopeValue, string> = {
  'org-members:read': 'Read organization members',
  'workspaces:create': 'Create workspaces',
  'workspace-members:write': 'Manage workspace members',
  'usage:read': 'Read usage',
  'usage-limits:write': 'Set credit limits',
  'access-requests:create': 'File access requests for members',
  'access-requests:review': 'Review access requests',
  'webhooks:manage': 'Manage webhooks',
}

/** Every grant an organization API key may hold, in the order the create dialog offers them. */
export const ORGANIZATION_API_KEY_SCOPE_OPTIONS = ORGANIZATION_API_KEY_SCOPE_VALUES.map(
  (scope) => ({
    value: scope,
    label: SCOPE_LABELS[scope],
  })
)

export function organizationApiKeyScopeLabel(scope: OrganizationApiKeyScopeValue): string {
  return SCOPE_LABELS[scope]
}
