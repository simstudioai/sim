import {
  previewDashboardEnterpriseReportingPeriod,
  retryDashboardEnterpriseConfigurationUpdate,
  revertDashboardEnterpriseToInvoicing,
  updateDashboardEnterpriseReportingPeriod,
  updateDashboardEnterpriseSeats,
  updateDashboardEnterpriseSelfServe,
} from '@/lib/admin/dashboard'
import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { type AdminUseCaseArgs, adminMutated, defineAdminUseCase } from '@/lib/admin/operation'

interface OrganizationInput {
  organizationId: string
}

type ReportingPeriodInput = OrganizationInput & {
  values: Parameters<typeof previewDashboardEnterpriseReportingPeriod>[1]
}

export const updateSeatsUseCase = defineAdminUseCase(
  adminDashboardOperations.updateSeats,
  async ({ input, actor }: AdminUseCaseArgs<OrganizationInput & { seats: number }>) => {
    await updateDashboardEnterpriseSeats(input.organizationId, input.seats, await actor())
    return adminMutated
  }
)

export const updateSelfServeUseCase = defineAdminUseCase(
  adminDashboardOperations.updateSelfServe,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<
    OrganizationInput & { values: Parameters<typeof updateDashboardEnterpriseSelfServe>[1] }
  >) => {
    await updateDashboardEnterpriseSelfServe(input.organizationId, input.values, await actor())
    return adminMutated
  }
)

export const revertToInvoicingUseCase = defineAdminUseCase(
  adminDashboardOperations.revertToInvoicing,
  async ({ input, actor }: AdminUseCaseArgs<OrganizationInput>) => {
    await revertDashboardEnterpriseToInvoicing(input.organizationId, await actor())
    return adminMutated
  }
)

export const previewReportingPeriodUseCase = defineAdminUseCase(
  adminDashboardOperations.previewReportingPeriod,
  async ({ input }: AdminUseCaseArgs<ReportingPeriodInput>) => ({
    data: await previewDashboardEnterpriseReportingPeriod(input.organizationId, input.values),
  })
)

export const updateReportingPeriodUseCase = defineAdminUseCase(
  adminDashboardOperations.updateReportingPeriod,
  async ({ input, actor }: AdminUseCaseArgs<ReportingPeriodInput>) => {
    await updateDashboardEnterpriseReportingPeriod(
      input.organizationId,
      input.values,
      await actor()
    )
    return adminMutated
  }
)

export const retryConfigurationUpdateUseCase = defineAdminUseCase(
  adminDashboardOperations.retryConfigurationUpdate,
  async ({ input, actor }: AdminUseCaseArgs<OrganizationInput & { operationId: string }>) => {
    await retryDashboardEnterpriseConfigurationUpdate(
      input.organizationId,
      input.operationId,
      await actor()
    )
    return adminMutated
  }
)
