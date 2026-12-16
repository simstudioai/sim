import { createLogger } from '@sim/logger'
import { transferOwnershipContract } from '@/lib/api/contracts/organization'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { setActiveOrganizationForCurrentSession } from '@/lib/auth/active-organization'
import { transferOrganizationOwner } from '@/lib/organizations/application/members'
import { organizationOperations } from '@/lib/organizations/application/operations'

const logger = createLogger('TransferOwnershipAPI')

export const POST = defineInternalJsonRoute({
  contract: transferOwnershipContract,
  auth: internalSessionAuth,
  operation: organizationOperations.transferOwnership,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing organization ownership administration behavior.',
  }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    newOwnerUserId: body.newOwnerUserId,
    alsoLeave: body.alsoLeave,
  }),
  useCase: transferOrganizationOwner,
  present: (result) => ({
    success: true,
    transferred: true,
    left: result.left,
    details: {
      workspacesReassigned: result.transfer.workspacesReassigned,
      billedAccountReassigned: result.transfer.billedAccountReassigned,
      overageMigrated: result.transfer.overageMigrated,
      billingBlockInherited: result.transfer.billingBlockInherited,
      ...(result.left ? { billingActions: result.billingActions } : {}),
    },
  }),
  async onSuccess({ input, result }) {
    if (!result.left) return
    try {
      await setActiveOrganizationForCurrentSession(null)
    } catch (error) {
      logger.warn('Failed to clear active organization after transfer-and-leave', {
        organizationId: input.organizationId,
        error,
      })
    }
  },
})
