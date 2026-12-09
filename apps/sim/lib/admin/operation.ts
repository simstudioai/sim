import type { AdminPrincipal, Principal } from '@sim/auth/principal'
import type { ApplicationOperation } from '@/lib/core/application/operation'
import { assertOperationCapability } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

interface AdminOperation extends ApplicationOperation {
  readonly authority: 'admin'
  readonly principalKinds: readonly ['admin']
  /** `write` refuses a read-only Admin credential. */
  readonly access?: 'read' | 'write'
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
