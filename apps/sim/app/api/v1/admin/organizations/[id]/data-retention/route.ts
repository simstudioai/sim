import { updateAdminOrganizationDataRetention } from '@/lib/admin/organizations/settings'
import { adminV1UpdateOrganizationDataRetentionContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

/**
 * Sets an organization's data-retention settings so a self-hosted deployment can provision them
 * from its own configuration management. Omitted keys keep their value; `null` hours mean forever.
 * Windows take effect only once the cleanup pass is on (`DATA_RETENTION_ENABLED` or
 * `ENTERPRISE_ENABLED` when billing is off).
 */
export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateOrganizationDataRetentionContract,
  operation: updateAdminOrganizationDataRetention.operation,
  useCase: updateAdminOrganizationDataRetention,
  errorPolicy: adminErrorPolicy('Failed to update data retention'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, settings: body }),
})
