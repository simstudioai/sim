import { memberUsageLimitKind } from '@/lib/access-requests/application/kinds/member-usage-limit'
import { permissionKind } from '@/lib/access-requests/application/kinds/permission'
import type { AccessRequestKindResolver } from '@/lib/access-requests/application/kinds/types'
import { workspaceMembershipKind } from '@/lib/access-requests/application/kinds/workspace-membership'
import { workspaceUsageLimitKind } from '@/lib/access-requests/application/kinds/workspace-usage-limit'
import type { StoredAccessRequestTarget } from '@/lib/access-requests/targets'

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
