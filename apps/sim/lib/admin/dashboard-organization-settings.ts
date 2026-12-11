import {
  getDashboardOrganization,
  listDashboardOrganizations,
  renameDashboardOrganization,
  transferDashboardOrganizationOwnership,
  updateDashboardOrganizationLimits,
} from '@/lib/admin/dashboard'
import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { updateDashboardExternalCollaboratorUsageLimit } from '@/lib/admin/external-collaborators'
import { type AdminUseCaseArgs, adminMutated, defineAdminUseCase } from '@/lib/admin/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

interface OrganizationInput {
  organizationId: string
}

export const listDashboardOrganizationsUseCase = defineAdminUseCase(
  adminDashboardOperations.listOrganizations,
  async ({ input }: AdminUseCaseArgs<Parameters<typeof listDashboardOrganizations>[0]>) =>
    listDashboardOrganizations(input)
)

export const getDashboardOrganizationUseCase = defineAdminUseCase(
  adminDashboardOperations.getOrganization,
  async ({
    input,
  }: AdminUseCaseArgs<
    OrganizationInput & { pagination: NonNullable<Parameters<typeof getDashboardOrganization>[1]> }
  >) => {
    const organization = await getDashboardOrganization(input.organizationId, input.pagination)
    if (!organization) throw new OrchestrationError('not_found', 'Organization not found')
    return { data: organization }
  }
)

export const renameOrganizationUseCase = defineAdminUseCase(
  adminDashboardOperations.renameOrganization,
  async ({ input, actor }: AdminUseCaseArgs<OrganizationInput & { name: string }>) => {
    await renameDashboardOrganization(input.organizationId, input.name, await actor())
    return adminMutated
  }
)

export const updateLimitsUseCase = defineAdminUseCase(
  adminDashboardOperations.updateLimits,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<
    OrganizationInput & { values: Parameters<typeof updateDashboardOrganizationLimits>[1] }
  >) => {
    await updateDashboardOrganizationLimits(input.organizationId, input.values, await actor())
    return adminMutated
  }
)

export const updateExternalCollaboratorLimitUseCase = defineAdminUseCase(
  adminDashboardOperations.updateExternalCollaboratorLimit,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<
    OrganizationInput & { userId: string; usageLimitDollars: number | null }
  >) => {
    await updateDashboardExternalCollaboratorUsageLimit(
      input.organizationId,
      input.userId,
      input.usageLimitDollars,
      await actor()
    )
    return adminMutated
  }
)

export const transferOwnershipUseCase = defineAdminUseCase(
  adminDashboardOperations.transferOwnership,
  async ({ input, actor }: AdminUseCaseArgs<OrganizationInput & { newOwnerUserId: string }>) => {
    await transferDashboardOrganizationOwnership(
      input.organizationId,
      input.newOwnerUserId,
      await actor()
    )
    return adminMutated
  }
)
