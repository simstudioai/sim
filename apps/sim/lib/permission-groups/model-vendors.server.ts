import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { ModelVendorId } from '@/lib/permission-groups/model-vendors'
import {
  getUserPermissionConfig,
  getUserPermissionConfigForOrganization,
} from '@/lib/permission-groups/resolve.server'

interface ModelVendorSubject {
  /** The person whose group decides, or `null` when nobody is acting and no group applies. */
  userId: string | null
  workspaceId?: string | null
  organizationId?: string | null
  /** Whether the person's access grants count; false for a run no person started. */
  grants?: boolean
}

/** Whether the acting person's group lets a surface outside the tool executor call a model vendor. */
export async function isModelVendorAllowed(
  vendor: ModelVendorId,
  { userId, workspaceId, organizationId, grants = true }: ModelVendorSubject
): Promise<boolean> {
  if (!userId) return true
  const config = workspaceId
    ? grants
      ? await resolvePermissionGroupConfig(userId, workspaceId, undefined)
      : await getUserPermissionConfig(userId, workspaceId, undefined, { grants })
    : organizationId
      ? await getUserPermissionConfigForOrganization(organizationId, grants ? userId : null)
      : null
  return !config?.deniedModelVendors.includes(vendor)
}
