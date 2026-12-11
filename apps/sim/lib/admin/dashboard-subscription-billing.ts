import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import {
  getDashboardSubscriptionBillingActions,
  refundDashboardSubscriptionPayment,
  requestDashboardSubscriptionCancellation,
} from '@/lib/admin/subscription-lifecycle'

export const getBillingActionsUseCase = defineAdminUseCase(
  adminDashboardOperations.getBillingActions,
  async ({ input }: AdminUseCaseArgs<{ organizationId: string }>) => ({
    data: await getDashboardSubscriptionBillingActions(input.organizationId),
  })
)

export const cancelSubscriptionUseCase = defineAdminUseCase(
  adminDashboardOperations.cancelSubscription,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<
    Omit<Parameters<typeof requestDashboardSubscriptionCancellation>[0], 'actor'>
  >) => ({
    data: await requestDashboardSubscriptionCancellation({ ...input, actor: await actor() }),
  })
)

export const refundPaymentUseCase = defineAdminUseCase(
  adminDashboardOperations.refundPayment,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<
    Omit<Parameters<typeof refundDashboardSubscriptionPayment>[0], 'actor'>
  >) => ({
    data: await refundDashboardSubscriptionPayment({ ...input, actor: await actor() }),
  })
)
