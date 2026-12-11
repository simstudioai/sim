import { NextResponse } from 'next/server'
import { transferAdminOrganizationOwnership } from '@/lib/admin/organizations/application'
import { adminV1TransferOwnershipContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  parseOptions: {
    ...adminRoute.parseOptions,
    invalidJsonResponse: () =>
      NextResponse.json(
        { error: { code: 'BAD_REQUEST', message: 'Invalid request body' } },
        { status: 400 }
      ),
  },
  contract: adminV1TransferOwnershipContract,
  operation: transferAdminOrganizationOwnership.operation,
  useCase: transferAdminOrganizationOwnership,
  errorPolicy: adminErrorPolicy('Failed to transfer ownership'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    newOwnerUserId: body.newOwnerUserId,
    currentOwnerUserId: body.currentOwnerUserId,
  }),
})
