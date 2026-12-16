import { getMemberOperationUseCase } from '@/lib/admin/dashboard-members'
import { adminDashboardMemberOperationContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardMemberOperationContract,
  operation: getMemberOperationUseCase.operation,
  useCase: getMemberOperationUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to load member operation'),
  mapInput: ({ params }) => ({ organizationId: params.id, operationId: params.operationId }),
})
