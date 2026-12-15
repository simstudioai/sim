import { type Principal, requirePrincipalSubjectUserId } from '@sim/auth/principal'
import type { WorkspaceMembershipActor } from '@/lib/workspaces/permissions/membership-store'

/** Who a membership change acts as: the organization for its own API key, otherwise the person. */
export function workspaceMembershipActor(principal: Principal): WorkspaceMembershipActor {
  return principal.kind === 'organization_api_key'
    ? { kind: 'organization', organizationId: principal.organizationId }
    : { kind: 'user', userId: requirePrincipalSubjectUserId(principal) }
}
