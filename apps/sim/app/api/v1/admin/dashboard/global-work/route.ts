import { getGlobalWorkUseCase } from '@/lib/admin/dashboard-global-work'
import { adminV1GetGlobalWorkContract } from '@/lib/api/contracts/v1/admin/global-work'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetGlobalWorkContract,
  operation: getGlobalWorkUseCase.operation,
  useCase: getGlobalWorkUseCase,
  errorPolicy: adminErrorPolicy('Failed to build Global Work summary'),
  mapInput: ({ query }) => query,
})
