import { grantDashboardOrganizationBalance, grantDashboardUserBalance } from '@/lib/admin/dashboard'
import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'

interface BalanceGrantInput {
  amountDollars: number
  reason?: string
  operationId: string
}

export const grantUserBalanceUseCase = defineAdminUseCase(
  adminDashboardOperations.grantUserBalance,
  async ({ input, actor }: AdminUseCaseArgs<BalanceGrantInput & { userId: string }>) => {
    const result = await grantDashboardUserBalance(
      input.userId,
      input.amountDollars,
      input.reason,
      input.operationId,
      await actor()
    )
    return { data: { success: true as const, ...result } }
  }
)

export const grantOrganizationBalanceUseCase = defineAdminUseCase(
  adminDashboardOperations.grantOrganizationBalance,
  async ({ input, actor }: AdminUseCaseArgs<BalanceGrantInput & { organizationId: string }>) => {
    const result = await grantDashboardOrganizationBalance(
      input.organizationId,
      input.amountDollars,
      input.reason,
      input.operationId,
      await actor()
    )
    return { data: { success: true as const, ...result } }
  }
)
