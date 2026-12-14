import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  getWorkspaceMoveOperation,
  getWorkspaceMovePreflight,
  moveWorkspaceToOrganization,
  retryWorkspaceMoveFollowUpJob,
  searchWorkspaceMoveCandidates,
  toWorkspaceMoveOperationView,
  WorkspaceMoveError,
} from '@/lib/workspaces/admin-move'

const logger = createLogger('AdminDashboardWorkspaceMoves')

/**
 * Runs a move step, answering a refused move as the operator's to fix: a missing workspace or
 * organization is a 404 when `notFound` says so, a personal-organization refusal a 409, and any
 * other refusal a 400 with its own message.
 * An unexpected failure is logged under `failureLog` when given.
 */
async function refusingWorkspaceMoveErrors<T>(
  run: () => Promise<T>,
  notFound: boolean,
  failureLog?: { message: string; workspaceId: string }
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof WorkspaceMoveError)) {
      if (failureLog) {
        logger.error(failureLog.message, {
          error: getErrorMessage(error),
          workspaceId: failureLog.workspaceId,
        })
      }
      throw error
    }
    if (
      notFound &&
      (error.code === 'workspace-not-found' || error.code === 'organization-not-found')
    ) {
      throw new OrchestrationError(
        'not_found',
        error.code === 'workspace-not-found' ? 'Workspace not found' : 'Organization not found',
        { cause: error }
      )
    }
    if (
      error.code === 'destination-personal-organization' ||
      error.code === 'holds-moved-personal-chats'
    ) {
      throw new OrchestrationError('conflict', error.message, { cause: error })
    }
    throw new OrchestrationError('validation', error.message, { cause: error })
  }
}

interface MoveTarget {
  workspaceId: string
  destinationOrganizationId: string
  expectedOwnerId?: string
}

export const searchWorkspacesUseCase = defineAdminUseCase(
  adminDashboardOperations.searchWorkspaces,
  async ({ input }: AdminUseCaseArgs<{ search: string; limit: number; offset: number }>) =>
    searchWorkspaceMoveCandidates(input.search, input.limit, input.offset)
)

export const getWorkspaceMovePreflightUseCase = defineAdminUseCase(
  adminDashboardOperations.getWorkspaceMovePreflight,
  async ({ input }: AdminUseCaseArgs<Omit<MoveTarget, 'expectedOwnerId'>>) =>
    refusingWorkspaceMoveErrors(
      async () => ({
        data: await getWorkspaceMovePreflight(input.workspaceId, input.destinationOrganizationId),
      }),
      true,
      { message: 'Failed to build workspace move preflight', workspaceId: input.workspaceId }
    )
)

export const moveWorkspaceUseCase = defineAdminUseCase(
  adminDashboardOperations.moveWorkspace,
  async ({ input, actor }: AdminUseCaseArgs<MoveTarget & { operationId: string }>) =>
    refusingWorkspaceMoveErrors(
      async () => {
        const mover = await actor()
        const summary = await moveWorkspaceToOrganization({
          workspaceId: input.workspaceId,
          destinationOrganizationId: input.destinationOrganizationId,
          expectedOwnerId: input.expectedOwnerId,
          adminEmail: mover.email ?? 'admin-api@sim.ai',
          auditActor: mover,
          auditOperationId: input.operationId,
          operationCorrelationId: input.operationId,
          durableOperationId: input.operationId,
        })
        return { data: await toWorkspaceMoveOperationView(summary, input.operationId) }
      },
      true,
      { message: 'Failed to move workspace into organization', workspaceId: input.workspaceId }
    )
)

/** Reloading a move replays its idempotent audit records, so the read needs full access. */
export const getWorkspaceMoveOperationUseCase = defineAdminUseCase(
  adminDashboardOperations.getWorkspaceMoveOperation,
  async ({ input }: AdminUseCaseArgs<MoveTarget & { operationId: string }>) =>
    refusingWorkspaceMoveErrors(
      async () => ({
        data: await getWorkspaceMoveOperation(
          input.workspaceId,
          input.destinationOrganizationId,
          input.expectedOwnerId,
          input.operationId
        ),
      }),
      false
    )
)

export const retryWorkspaceMoveFollowUpJobUseCase = defineAdminUseCase(
  adminDashboardOperations.retryWorkspaceMoveFollowUpJob,
  async ({ input, actor }: AdminUseCaseArgs<MoveTarget & { operationId: string; jobId: string }>) =>
    refusingWorkspaceMoveErrors(
      async () => ({
        data: await retryWorkspaceMoveFollowUpJob({
          workspaceId: input.workspaceId,
          destinationOrganizationId: input.destinationOrganizationId,
          expectedOwnerId: input.expectedOwnerId,
          operationId: input.operationId,
          jobEventId: input.jobId,
          actor: await actor(),
        }),
      }),
      false
    )
)
