import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { describeError, isPostgresCommitRejection } from '@sim/utils/errors'
import {
  type AuthorizingUseCase,
  recordProjectedUseCaseAuditEntries,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application/authorized-workspace-use-case'
import { withExemptionAudit } from '@/lib/core/application/exemption-audit'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { withoutExemptionListener } from '@/lib/permission-groups/exemption-use.server'
import {
  createProjectFileAuthorizer,
  type ProjectFileAuthorizationContext,
  type ProjectFileTarget,
} from '@/lib/projects/files/application/authorization'
import type { ProjectFileOperation } from '@/lib/projects/files/application/operations'
import { notifyFileListChanged } from '@/lib/realtime/notify'

const logger = createLogger('ProjectFileUseCase')

interface ProjectFileUseCaseContext<I> {
  principal: Principal
  input: I
  context: ProjectFileAuthorizationContext
  request?: OrchestrationRequestContext
}

/** Project file operations authorize and mutate under the same canonical Project transaction. */
export function defineAuthorizedProjectFileUseCase<
  const O extends ProjectFileOperation,
  I extends ProjectFileTarget,
  R,
  P = undefined,
>(definition: {
  operation: O
  isolationLevel?: 'repeatable read'
  prepare?(args: ProjectFileUseCaseContext<I>): Promise<P>
  /**
   * A `prepare` that authorizes through its own snapshot use case and so needs no preflight
   * transaction; it runs its outbound I/O in the snapshot's organization itself.
   */
  prepareFromSnapshot?(args: Omit<ProjectFileUseCaseContext<I>, 'context'>): Promise<P>
  execute(args: ProjectFileUseCaseContext<I> & { tx: DbTransaction; prepared?: P }): Promise<R>
  onCommitFailure?(
    args: ProjectFileUseCaseContext<I> & { prepared: P; error: unknown }
  ): Promise<void>
  projectAudit?(
    args: ProjectFileUseCaseContext<I> & { result: NoInfer<R> }
  ): WorkspaceUseCaseAuditEntry | WorkspaceUseCaseAuditEntry[]
  afterSuccess?(args: ProjectFileUseCaseContext<I> & { result: NoInfer<R> }): void | Promise<void>
  invalidatesFileList?:
    boolean | ((args: ProjectFileUseCaseContext<I> & { result: NoInfer<R> }) => boolean)
}): AuthorizingUseCase<O, I, R> {
  if (definition.prepareFromSnapshot && (definition.prepare || definition.onCommitFailure))
    throw new Error('A snapshot-prepared use case cannot also define prepare or onCommitFailure')
  return {
    operation: definition.operation,
    delegationAudience: definition.operation.delegationAudience,
    async authorize(args) {
      const authorize = await createProjectFileAuthorizer(
        args.principal,
        definition.operation,
        args.input
      )
      await withoutExemptionListener(() => db.transaction(authorize))
    },
    async execute(args) {
      return withExemptionAudit(
        { principal: args.principal, operation: definition.operation },
        async () => {
          let prepared: P | undefined
          let preparationContext: ProjectFileAuthorizationContext | undefined
          const prepare = definition.prepare
          if (prepare) {
            const preflight = await createProjectFileAuthorizer(
              args.principal,
              definition.operation,
              args.input
            )
            const context = await db.transaction(preflight)
            preparationContext = context
            prepared = await runWithOutboundOrganization(context.organizationId, () =>
              prepare({ ...args, context })
            )
          } else if (definition.prepareFromSnapshot) {
            prepared = await definition.prepareFromSnapshot(args)
          }
          let committed: { context: ProjectFileAuthorizationContext; result: R }
          let callbackCompleted = false
          try {
            const authorize = await createProjectFileAuthorizer(
              args.principal,
              definition.operation,
              args.input
            )
            committed = await db.transaction(
              async (tx) => {
                const context = await authorize(tx)
                const result = await runWithOutboundOrganization(context.organizationId, () =>
                  definition.execute({ ...args, context, tx, prepared })
                )
                callbackCompleted = true
                return { context, result }
              },
              definition.isolationLevel ? { isolationLevel: definition.isolationLevel } : undefined
            )
          } catch (error) {
            if (callbackCompleted && !isPostgresCommitRejection(error)) {
              logger.error(
                'Project file commit outcome is uncertain; retaining prepared resources',
                {
                  operation: definition.operation.id,
                  projectId: args.input.projectId,
                  fileId: args.input.fileId,
                  error: describeError(error),
                }
              )
            } else if (prepared !== undefined && preparationContext) {
              try {
                await definition.onCommitFailure?.({
                  ...args,
                  context: preparationContext,
                  prepared,
                  error,
                })
              } catch (cleanupError) {
                logger.error('Project file failure cleanup could not complete', {
                  operation: definition.operation.id,
                  owner: preparationContext.owner,
                  fileId: args.input.fileId,
                  error: describeError(cleanupError),
                })
              }
            }
            throw error
          }
          const { context, result } = committed
          const resultContext = { ...args, context, result }
          const invalidates = definition.invalidatesFileList
          if (typeof invalidates === 'function' ? invalidates(resultContext) : invalidates) {
            await notifyFileListChanged(context.owner)
          }
          const audit = definition.projectAudit?.(resultContext)
          if (audit !== undefined) {
            recordProjectedUseCaseAuditEntries(
              definition.operation,
              null,
              args.principal,
              args.request,
              Array.isArray(audit) ? audit : [audit],
              context.organizationId ?? undefined
            )
          }
          await definition.afterSuccess?.(resultContext)
          return result
        }
      )
    },
  }
}
