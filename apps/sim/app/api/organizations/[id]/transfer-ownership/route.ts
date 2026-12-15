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
  present: ({ transfer, left, leaveError, leaveBillingActions }) =>
    leaveError
      ? { success: true, transferred: true, left: false, warning: leaveError }
      : {
          success: true,
          transferred: true,
          left,
          details: {
            workspacesReassigned: transfer.workspacesReassigned,
            billedAccountReassigned: transfer.billedAccountReassigned,
            overageMigrated: transfer.overageMigrated,
            billingBlockInherited: transfer.billingBlockInherited,
            ...(leaveBillingActions ? { billingActions: leaveBillingActions } : {}),
          },
        },
  statusForResult: ({ leaveError }) => (leaveError ? 207 : 200),
  async onSuccess({ input, result }) {
    if (result.leaveError) {
      logger.warn('Ownership transferred, but the previous owner could not leave', {
        organizationId: input.organizationId,
        error: result.leaveError,
      })
      return
    }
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
