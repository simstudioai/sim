import { getMemberPreflightUseCase } from '@/lib/admin/dashboard-members'
import { adminDashboardMemberPreflightContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardMemberPreflightContract,
  operation: getMemberPreflightUseCase.operation,
  useCase: getMemberPreflightUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to prepare member transfer'),
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    userId: query.userId,
    page: { search: query.search, limit: query.limit, offset: query.offset },
  }),
})
