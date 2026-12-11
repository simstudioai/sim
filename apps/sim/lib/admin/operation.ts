import type { AdminPrincipal, Principal } from '@sim/auth/principal'
import { resolveAdminActor } from '@/lib/admin/actor'
import type { AdminMutationActor } from '@/lib/admin/dashboard'
import type { ApplicationOperation, OperationUseCase } from '@/lib/core/application/operation'
import { assertOperationCapability } from '@/lib/core/application/operation'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'

interface AdminOperation extends ApplicationOperation {
  readonly authority: 'admin'
  readonly principalKinds: readonly ['admin']
  /**
   * `write` refuses a read-only Admin credential. A read that returns secrets (raw workflow state,
   * outbox payloads, redeemable codes) or changes anything is `write` too.
   */
  readonly access: 'read' | 'write'
}

/** Declares a platform-administration operation: Admin credentials only, never a membership. */
export function defineAdminOperation<const O extends AdminOperation>(operation: O): O {
  assertOperationCapability(operation)
  Object.freeze(operation.principalKinds)
  return Object.freeze(operation)
}

/** The Admin principal, refusing any other caller and, for `write`, a read-only credential. */
export function requireAdmin(principal: Principal, access: 'read' | 'write'): AdminPrincipal {
  if (principal.kind !== 'admin') {
    throw new OrchestrationError('forbidden', 'Admin credential required')
  }
  if (access === 'write' && principal.access !== 'write') {
    throw new OrchestrationError('forbidden', 'Full Admin access required')
  }
  return principal
}

/**
 * A failure the Admin API answers as a 500 carrying this message rather than the route's static
 * one, for operations whose callers have always read the domain's own reason.
 */
export class AdminOperationFailedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AdminOperationFailedError'
  }
}

/** The body every Admin dashboard mutation without a result answers with. */
export const adminMutated = { data: { success: true as const } }

/** What an Admin use case runs with: the admitted Admin principal and its input. */
export interface AdminUseCaseArgs<I> {
  admin: AdminPrincipal
  input: I
  request?: OrchestrationRequestContext
  /** Who the action is recorded as taken by (see `resolveAdminActor`); looked up on first call. */
  actor: () => Promise<AdminMutationActor>
}

/**
 * An Admin use case that admits only an Admin credential with the operation's declared access.
 * Its `authorize` is that check alone, which is what a `HEAD` on a `GET` that writes runs.
 */
export function defineAdminUseCase<const O extends AdminOperation, I, R>(
  operation: O,
  execute: (args: AdminUseCaseArgs<I>) => Promise<R>
): OperationUseCase<O, I, R> {
  return {
    operation,
    async authorize({ principal }) {
      requireAdmin(principal, operation.access)
    },
    async execute({ principal, input, request }) {
      const admin = requireAdmin(principal, operation.access)
      return execute({ admin, input, request, actor: () => resolveAdminActor(admin.credential) })
    },
  }
}
