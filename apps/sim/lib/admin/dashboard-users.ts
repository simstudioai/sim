import { listDashboardUsers } from '@/lib/admin/dashboard'
import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'

export const listDashboardUsersUseCase = defineAdminUseCase(
  adminDashboardOperations.listUsers,
  async ({ input }: AdminUseCaseArgs<Parameters<typeof listDashboardUsers>[0]>) =>
    listDashboardUsers(input)
)
