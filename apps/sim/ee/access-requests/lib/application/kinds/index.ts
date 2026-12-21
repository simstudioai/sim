import { memberUsageLimitKind } from '@/ee/access-requests/lib/application/kinds/member-usage-limit'
import { permissionKind } from '@/ee/access-requests/lib/application/kinds/permission'
import type { AccessRequestKindResolver } from '@/ee/access-requests/lib/application/kinds/types'
import { workspaceMembershipKind } from '@/ee/access-requests/lib/application/kinds/workspace-membership'
import { workspaceUsageLimitKind } from '@/ee/access-requests/lib/application/kinds/workspace-usage-limit'
import type { StoredAccessRequestTarget } from '@/ee/access-requests/lib/targets'

/** How a request with this target is reviewed and applied. */
export function accessRequestKindFor(target: StoredAccessRequestTarget): AccessRequestKindResolver {
  switch (target.kind) {
    case 'usage_limit':
      return memberUsageLimitKind
    case 'workspace_membership':
      return workspaceMembershipKind
    case 'workspace_usage_limit':
      return workspaceUsageLimitKind
    default:
      return permissionKind
  }
}
