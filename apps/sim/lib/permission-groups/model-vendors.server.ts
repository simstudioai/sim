import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { ModelVendorId } from '@/lib/permission-groups/model-vendors'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

interface ModelVendorSubject {
  /** The person whose group decides, or `null` when nobody is acting and no group applies. */
  userId: string | null
  workspaceId?: string | null
  organizationId?: string | null
}

/** Whether the acting person's group lets a surface outside the tool executor call a model vendor. */
export async function isModelVendorAllowed(
  vendor: ModelVendorId,
  { userId, workspaceId, organizationId }: ModelVendorSubject
): Promise<boolean> {
  if (!userId) return true
  const config = workspaceId
    ? await resolvePermissionGroupConfig(userId, workspaceId, undefined)
    : organizationId
      ? await getUserPermissionConfigForOrganization(organizationId, userId)
      : null
  return !config?.deniedModelVendors.includes(vendor)
}
