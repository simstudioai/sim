import { db } from '@sim/db'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  recordProjectedUseCaseAuditEntries,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application/authorized-workspace-use-case'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { withTransactionRetry } from '@/lib/db/transaction'
import type { DbClient, DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  type AccessRequestAdministration,
  type AccessRequestAuthorization,
  type AccessRequestSubjectClaim,
  authorizeAccessRequestAdministration,
  authorizeAccessRequestScope,
} from '@/ee/access-requests/lib/application/authorization'
import {
  ACCESS_REQUEST_DELEGATION_AUDIENCE,
  type AccessRequestOperation,
  type AccessRequestPrincipal,
} from '@/ee/access-requests/lib/application/operations'
import { requireAccessRequestPrincipal } from '@/ee/access-requests/lib/application/principal'
import type { AccessRequestScope } from '@/ee/access-requests/lib/targets'

/** What the funnel authorized: who acts, for whom, and in what scope. */
type Authorization = AccessRequestAuthorization | AccessRequestAdministration

interface AccessRequestCall<I> {
  principal: AccessRequestPrincipal
  input: I
  request?: OrchestrationRequestContext
}

/**
 * A mutation executes inside the funnel's transaction; a read runs on the pool-level client. One
 * object type per argument: TypeScript cannot match a generic spread against nested intersections.
 */
interface AccessRequestExecution<I, E extends DbOrTx, P, L> extends AccessRequestCall<I> {
  executor: E
  prepared: P
  /** What the definition's `lock` hook returned in this transaction; undefined without one. */
  locked: L | undefined
}

interface AccessRequestAuditProjection<I, R> extends AccessRequestCall<I> {
  executor: DbOrTx
  result: R
}

interface AccessRequestUseCaseDefinition<I, R, A extends Authorization> {
  operation: AccessRequestOperation
  scope(input: I): AccessRequestScope
  projectAudit?(args: A & AccessRequestAuditProjection<I, R>): WorkspaceUseCaseAuditEntry[]
  /** Work that follows the commit, such as reconciling what the committed change reaches. */
  afterCommit?(args: AccessRequestCall<I> & { result: R }): Promise<void>
}

/**
 * A mutation's hooks into its transaction. `lock` runs first, before the organization mutation
 * lock, for locks the platform orders ahead of it; what it returns reaches `execute` as `locked`.
 * `retryTransaction` names the errors after which the whole transaction is worth running again;
 * the last one is answered as a conflict.
 */
interface AccessRequestTransactionHooks<I, L> {
  lock?(args: AccessRequestCall<I> & { executor: DbTransaction }): Promise<L>
  retryTransaction?(error: unknown): boolean
}

interface PreparedAccessRequestUseCase<I, R, P, E extends DbOrTx, A extends Authorization, L>
  extends AccessRequestUseCaseDefinition<I, R, A> {
  prepare(args: A & AccessRequestCall<I>): Promise<P>
  execute(args: A & AccessRequestExecution<I, E, P, L>): Promise<R>
}

interface UnpreparedAccessRequestUseCase<I, R, E extends DbOrTx, A extends Authorization, L>
  extends AccessRequestUseCaseDefinition<I, R, A> {
  prepare?: never
  execute(args: A & AccessRequestExecution<I, E, undefined, L>): Promise<R>
}

type AccessRequestUseCase<I, R, P, E extends DbOrTx, A extends Authorization, L> =
  | PreparedAccessRequestUseCase<I, R, P, E, A, L>
  | UnpreparedAccessRequestUseCase<I, R, E, A, L>

type PreparedDefinition<I, R, P, A extends Authorization, L = undefined> =
  | (PreparedAccessRequestUseCase<I, R, P, DbTransaction, A, L> &
      AccessRequestTransactionHooks<I, L> & { mutation: true })
  | (PreparedAccessRequestUseCase<I, R, P, DbClient, A, undefined> & { mutation?: false })

type UnpreparedDefinition<I, R, A extends Authorization, L = undefined> =
  | (UnpreparedAccessRequestUseCase<I, R, DbTransaction, A, L> &
      AccessRequestTransactionHooks<I, L> & { mutation: true })
  | (UnpreparedAccessRequestUseCase<I, R, DbClient, A, undefined> & { mutation?: false })

type AnyAccessRequestUseCase<I, R, P, A extends Authorization, L> =
  | PreparedDefinition<I, R, P, A, L>
  | UnpreparedDefinition<I, R, A, L>

/** The member a member use case's input names, for one that lets a caller name another. */
interface MemberSubjectDeclaration<I> {
  subject?(input: I): AccessRequestSubjectClaim
}

/**
 * Authorizes the input's scope. Inside the transaction it runs again on the transaction's
 * connection with the locks held, given `expected`, the authorization taken before it opened.
 */
type Authorize<I, A extends Authorization> = (
  principal: AccessRequestPrincipal,
  input: I,
  executor?: DbTransaction,
  expected?: A
) => Promise<A>

/** How many times a transaction its definition calls worth retrying runs before a conflict. */
const TRANSACTION_ATTEMPTS = 5

type Execute<R, E extends DbOrTx, A extends Authorization, L> = (
  authorization: A,
  executor: E,
  locked: L | undefined
) => Promise<R>

/**
 * Runs preparation before any transaction opens and binds its result to `execute`, which then
 * runs with the authorization current where it executes.
 */
async function prepareExecution<I, R, P, E extends DbOrTx, A extends Authorization, L>(
  definition: AccessRequestUseCase<I, R, P, E, A, L>,
  call: AccessRequestCall<I>,
  authorization: A
): Promise<Execute<R, E, A, L>> {
  if (definition.prepare) {
    const prepared = await definition.prepare({ ...authorization, ...call })
    const executePrepared = definition.execute
    return (current, executor, locked) =>
      executePrepared({ ...current, ...call, executor, prepared, locked })
  }
  const executeUnprepared = definition.execute
  return (current, executor, locked) =>
    executeUnprepared({ ...current, ...call, executor, prepared: undefined, locked })
}

/** Shared funnel; preparation finishes before any transaction acquires locks. */
function defineAccessRequestUseCase<I, R, P, A extends Authorization, L>(
  definition: AnyAccessRequestUseCase<I, R, P, A, L>,
  authorize: Authorize<I, A>
): OperationUseCase<AccessRequestOperation, I, R> {
  return {
    operation: definition.operation,
    async authorize({ principal, input }) {
      requireAccessRequestPrincipal(principal, definition.operation)
      await authorize(principal, input)
    },
    async execute({ principal: caller, input, request }) {
      requireAccessRequestPrincipal(caller, definition.operation)
      const principal: AccessRequestPrincipal = caller
      const call: AccessRequestCall<I> = { principal, input, request }
      const initial = await authorize(principal, input)
      const { organizationId } = initial.context
      return runWithOutboundOrganization(organizationId, async () => {
        let authorization = initial
        let result: R
        if (definition.mutation) {
          const execute = await prepareExecution(definition, call, initial)
          const { retryTransaction } = definition
          try {
            result = await withTransactionRetry(
              async (executor) => {
                const locked = await definition.lock?.({ ...call, executor })
                if (organizationId) await acquireOrganizationMutationLock(executor, organizationId)
                authorization = await authorize(principal, input, executor, initial)
                return execute(authorization, executor, locked)
              },
              {
                attempts: TRANSACTION_ATTEMPTS,
                label: definition.operation.id,
                retryable: retryTransaction ?? (() => false),
              }
            )
          } catch (error) {
            if (retryTransaction?.(error))
              throw new OrchestrationError(
                'conflict',
                'This changed while it was saving. Try again.'
              )
            throw error
          }
        } else {
          const execute = await prepareExecution(definition, call, initial)
          result = await execute(initial, db, undefined)
        }
        if (definition.afterCommit) await definition.afterCommit({ ...call, result })
        if (definition.projectAudit) {
          recordProjectedUseCaseAuditEntries(
            definition.operation,
            authorization.context.workspaceId,
            principal,
            request,
            definition.projectAudit({ ...authorization, principal, input, executor: db, result }),
            authorization.context.organizationId ?? undefined
          )
        }
        return result
      })
    },
  }
}

export function defineAuthorizedAccessRequestUseCase<I, R, P>(
  definition: PreparedDefinition<I, R, P, AccessRequestAuthorization> & MemberSubjectDeclaration<I>
): OperationUseCase<AccessRequestOperation, I, R>
export function defineAuthorizedAccessRequestUseCase<I, R>(
  definition: UnpreparedDefinition<I, R, AccessRequestAuthorization> & MemberSubjectDeclaration<I>
): OperationUseCase<AccessRequestOperation, I, R>
/**
 * A use case on a member's own requests. The member is the caller unless `subject` names another,
 * which {@link authorizeAccessRequestScope} admits only with the organization's authority.
 */
export function defineAuthorizedAccessRequestUseCase<I, R, P = undefined>(
  definition: AnyAccessRequestUseCase<I, R, P, AccessRequestAuthorization, undefined> &
    MemberSubjectDeclaration<I>
): OperationUseCase<AccessRequestOperation, I, R> {
  if (definition.operation.admin) {
    throw new Error(`Operation ${definition.operation.id} is organization administration`)
  }
  return defineAccessRequestUseCase<I, R, P, AccessRequestAuthorization, undefined>(
    definition,
    (principal, input, executor, expected) =>
      authorizeAccessRequestScope(
        principal,
        definition.operation,
        definition.scope(input),
        definition.subject?.(input),
        executor,
        Boolean(executor),
        expected
      )
  )
}

export function defineAuthorizedAccessRequestAdministrationUseCase<I, R, P, L = undefined>(
  definition: PreparedDefinition<I, R, P, AccessRequestAdministration, L>
): OperationUseCase<AccessRequestOperation, I, R>
export function defineAuthorizedAccessRequestAdministrationUseCase<I, R, L = undefined>(
  definition: UnpreparedDefinition<I, R, AccessRequestAdministration, L>
): OperationUseCase<AccessRequestOperation, I, R>
/** A use case on an organization's request queue or its request settings. */
export function defineAuthorizedAccessRequestAdministrationUseCase<
  I,
  R,
  P = undefined,
  L = undefined,
>(
  definition: AnyAccessRequestUseCase<I, R, P, AccessRequestAdministration, L>
): OperationUseCase<AccessRequestOperation, I, R> {
  if (!definition.operation.admin) {
    throw new Error(`Operation ${definition.operation.id} is not organization administration`)
  }
  return defineAccessRequestUseCase<I, R, P, AccessRequestAdministration, L>(
    definition,
    (principal, input, executor, expected) =>
      authorizeAccessRequestAdministration(
        principal,
        definition.operation,
        definition.scope(input),
        executor,
        Boolean(executor),
        expected
      )
  )
}

/**
 * The workspace routes' copy of a member use case. Declaring the audience admits Chat acting for
 * the requester, pinned to its own workspace; the organization routes keep the shared use case,
 * so Chat never reaches them.
 */
export function admitWorkspaceDelegation<I, R>(
  useCase: OperationUseCase<AccessRequestOperation, I, R>
): OperationUseCase<AccessRequestOperation, I, R> {
  return Object.freeze({ ...useCase, delegationAudience: ACCESS_REQUEST_DELEGATION_AUDIENCE })
}
