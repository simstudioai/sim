import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { ActingSubject } from '@/lib/permission-groups/governed-subject'
import type { ModelVendorId } from '@/lib/permission-groups/model-vendors'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

interface ModelVendorScope {
  subject: ActingSubject
  workspaceId?: string | null
  organizationId?: string | null
}

/**
 * Whether the governing group lets a surface outside the tool executor call a model vendor: the
 * workspace's group, else the organization's default group, else nothing restricts it.
 */
export async function isModelVendorAllowed(
  vendor: ModelVendorId,
  scope: ModelVendorScope
): Promise<boolean> {
  const { subject, workspaceId, organizationId } = scope
  const config = workspaceId
    ? await resolvePermissionGroupConfig(subject, workspaceId, undefined)
    : organizationId
      ? await getUserPermissionConfigForOrganization(organizationId, subject)
      : null
  return !config?.deniedModelVendors.includes(vendor)
}
