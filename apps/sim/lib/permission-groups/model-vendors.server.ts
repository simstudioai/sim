import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { ModelVendorId } from '@/lib/permission-groups/model-vendors'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

interface ModelVendorSubject {
  /**
   * The person acting, or `null` for a caller with no person, such as an API key: the workspace's
   * group and grants.
   */
  userId: string | null
  workspaceId?: string | null
  organizationId?: string | null
  /** Whether the person's access grants count; false for a run no person started. */
  grants: boolean
}

/**
 * Whether the governing group lets a surface outside the tool executor call a model vendor: the
 * workspace's group, else the organization's default group, else nothing restricts it.
 */
export async function isModelVendorAllowed(
  vendor: ModelVendorId,
  subject: ModelVendorSubject
): Promise<boolean> {
  const { userId, workspaceId, organizationId, grants } = subject
  const config = workspaceId
    ? await resolvePermissionGroupConfig(userId, workspaceId, undefined, { grants })
    : organizationId
      ? await getUserPermissionConfigForOrganization(organizationId, grants ? userId : null)
      : null
  return !config?.deniedModelVendors.includes(vendor)
}
