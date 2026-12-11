import {
  deleteAdminPermissionGroups,
  listAdminPermissionGroups,
} from '@/lib/admin/access-control/application'
import {
  adminV1DeleteAccessControlContract,
  adminV1ListAccessControlContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListAccessControlContract,
  operation: listAdminPermissionGroups.operation,
  useCase: listAdminPermissionGroups,
  errorPolicy: adminErrorPolicy('Failed to list permission groups'),
  mapInput: ({ query }) => query,
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1DeleteAccessControlContract,
  operation: deleteAdminPermissionGroups.operation,
  useCase: deleteAdminPermissionGroups,
  errorPolicy: adminErrorPolicy('Failed to delete permission groups'),
  mapInput: ({ query }) => ({
    organizationId: query.organizationId,
    reason: query.reason || 'Enterprise plan churn cleanup',
  }),
})
