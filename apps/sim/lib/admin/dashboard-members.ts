import {
  getDashboardMemberTransferPreflight,
  removeDashboardOrganizationMember,
  updateDashboardOrganizationMember,
} from '@/lib/admin/dashboard'
import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import {
  getAdminMemberOperation,
  retryAdminMemberFollowUpJob,
  startAdminMemberOperation,
} from '@/lib/admin/member-operation'
import { type AdminUseCaseArgs, adminMutated, defineAdminUseCase } from '@/lib/admin/operation'

interface OrganizationMemberInput {
  organizationId: string
  memberId: string
}

interface MemberOperationInput {
  organizationId: string
  operationId: string
}

export const getMemberPreflightUseCase = defineAdminUseCase(
  adminDashboardOperations.getMemberPreflight,
  async ({
    input,
  }: AdminUseCaseArgs<{
    organizationId: string
    userId: string
    page: NonNullable<Parameters<typeof getDashboardMemberTransferPreflight>[2]>
  }>) => ({
    data: await getDashboardMemberTransferPreflight(input.organizationId, input.userId, input.page),
  })
)

export const addMemberUseCase = defineAdminUseCase(
  adminDashboardOperations.addMember,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<
    MemberOperationInput & { values: Parameters<typeof startAdminMemberOperation>[2] }
  >) => ({
    data: await startAdminMemberOperation(
      input.operationId,
      input.organizationId,
      input.values,
      await actor()
    ),
  })
)

export const updateOrganizationMemberUseCase = defineAdminUseCase(
  adminDashboardOperations.updateOrganizationMember,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<
    OrganizationMemberInput & { values: Parameters<typeof updateDashboardOrganizationMember>[2] }
  >) => {
    await updateDashboardOrganizationMember(
      input.organizationId,
      input.memberId,
      input.values,
      await actor()
    )
    return adminMutated
  }
)

export const removeOrganizationMemberUseCase = defineAdminUseCase(
  adminDashboardOperations.removeOrganizationMember,
  async ({ input, actor }: AdminUseCaseArgs<OrganizationMemberInput>) => {
    await removeDashboardOrganizationMember(input.organizationId, input.memberId, await actor())
    return adminMutated
  }
)

export const getMemberOperationUseCase = defineAdminUseCase(
  adminDashboardOperations.getMemberOperation,
  async ({ input }: AdminUseCaseArgs<MemberOperationInput>) => ({
    data: await getAdminMemberOperation(input.organizationId, input.operationId),
  })
)

export const retryMemberFollowUpJobUseCase = defineAdminUseCase(
  adminDashboardOperations.retryMemberFollowUpJob,
  async ({ input, actor }: AdminUseCaseArgs<MemberOperationInput & { jobId: string }>) => ({
    data: await retryAdminMemberFollowUpJob(
      input.organizationId,
      input.operationId,
      input.jobId,
      await actor()
    ),
  })
)
