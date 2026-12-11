import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { getGlobalWorkSummary } from '@/lib/global-work/summary'

export const getGlobalWorkUseCase = defineAdminUseCase(
  adminDashboardOperations.getGlobalWork,
  async ({
    input,
  }: AdminUseCaseArgs<{ month?: string; userId?: string; organizationId?: string }>) => {
    const filter = input.userId
      ? ({ type: 'user', id: input.userId } as const)
      : input.organizationId
        ? ({ type: 'organization', id: input.organizationId } as const)
        : undefined
    return { data: await getGlobalWorkSummary(input.month, new Date(), filter) }
  }
)
