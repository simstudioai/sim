import { refundPaymentUseCase } from '@/lib/admin/dashboard-subscription-billing'
import { RefundOperationRejectedError } from '@/lib/admin/subscription-lifecycle'
import { adminDashboardRefundContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminErrorEnvelope, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute, extendInternalErrorPolicy } from '@/lib/api/server/routes'

/** A refused refund created no refund operation, which the dashboard is told in `details`. */
const refundErrorPolicy = extendInternalErrorPolicy(
  adminDashboardErrorPolicy('Could not issue refund'),
  (error) =>
    error instanceof RefundOperationRejectedError
      ? adminErrorEnvelope(400, 'BAD_REQUEST', error.message, { refundOperation: 'not_created' })
      : null
)

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRefundContract,
  operation: refundPaymentUseCase.operation,
  useCase: refundPaymentUseCase,
  errorPolicy: refundErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
})
