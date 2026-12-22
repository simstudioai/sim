import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import {
  createAdminInvitationOperation,
  getAdminInvitationOperation,
  retryAdminInvitationOperationJob,
} from '@/lib/admin/invitation-operation'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'

interface InvitationOperationInput {
  organizationId: string
  operationId: string
}

export const invitePeopleUseCase = defineAdminUseCase(
  adminDashboardOperations.invitePeople,
  async ({
    input,
    actor,
  }: AdminUseCaseArgs<Omit<Parameters<typeof createAdminInvitationOperation>[0], 'actor'>>) => ({
    data: await createAdminInvitationOperation({ ...input, actor: await actor() }),
  })
)

export const getInvitationOperationUseCase = defineAdminUseCase(
  adminDashboardOperations.getInvitationOperation,
  async ({ input }: AdminUseCaseArgs<InvitationOperationInput>) => ({
    data: await getAdminInvitationOperation(input.organizationId, input.operationId),
  })
)

export const retryInvitationOperationJobUseCase = defineAdminUseCase(
  adminDashboardOperations.retryInvitationOperationJob,
  async ({ input }: AdminUseCaseArgs<InvitationOperationInput & { jobId: string }>) => ({
    data: await retryAdminInvitationOperationJob(
      input.organizationId,
      input.operationId,
      input.jobId
    ),
  })
)
