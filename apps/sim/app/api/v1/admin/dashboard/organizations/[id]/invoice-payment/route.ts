import { revertToInvoicingUseCase } from '@/lib/admin/dashboard-enterprise-plan'
import { adminDashboardRevertToInvoicingContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRevertToInvoicingContract,
  operation: revertToInvoicingUseCase.operation,
  useCase: revertToInvoicingUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to return to invoice payment'),
  mapInput: ({ params }) => ({ organizationId: params.id }),
})
