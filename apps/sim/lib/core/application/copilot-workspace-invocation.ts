import type { DelegatedPrincipal, Principal } from '@sim/auth/principal'
import type { ApplicationOperation, OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { TurnSecretAuthority } from '@/lib/mothership/secret-mount-policy'

/**
 * In-process admission evidence, never serialized into a job, token, checkpoint, or wire field.
 * Each admitted invocation keeps its run's secret authority, so every route the run reaches
 * resolves secrets as the run itself may.
 */
const ADMITTED = new WeakMap<DelegatedPrincipal, TurnSecretAuthority>()

/**
 * Copilot principals minted for a turn whose user is the person acting, so that person's access
 * grants count. In-process only: a principal that was never marked, or was serialized, holds none.
 */
const ACTING = new WeakSet<Principal>()

export function markActingCopilotPrincipal(principal: Principal): void {
  ACTING.add(principal)
}

/** Whether `principal` is a current Copilot principal minted for an acting person's turn. */
export function isActingCopilotPrincipal(principal: Principal): boolean {
  return ACTING.has(principal) && 'expiresAt' in principal && principal.expiresAt > new Date()
}

export function markCopilotWorkspaceInvocation(
  principal: DelegatedPrincipal,
  secretAuthority: TurnSecretAuthority
): void {
  if (
    principal.serviceId !== 'copilot' ||
    !principal.subjectUserId ||
    !principal.workspaceId ||
    principal.expiresAt <= new Date()
  ) {
    throw new Error(
      'Private workspace invocation requires current subject-bearing Copilot delegation'
    )
  }
  ADMITTED.set(principal, secretAuthority)
  if (secretAuthority.userIsActing) ACTING.add(principal)
}

/** The run's secret authority when `principal` is a current Copilot invocation, else none. */
export function copilotInvocationSecretAuthority(
  principal: Principal
): TurnSecretAuthority | undefined {
  return principal.kind === 'delegated' && isCopilotWorkspaceInvocation(principal)
    ? ADMITTED.get(principal)
    : undefined
}

export function isCopilotWorkspaceInvocation(principal: DelegatedPrincipal): boolean {
  return (
    ADMITTED.has(principal) && principal.serviceId === 'copilot' && principal.expiresAt > new Date()
  )
}

const NESTED_RESOURCE_SCOPE_KEYS = ['fileId', 'tableId', 'credentialId', 'mcpServerId'] as const

export type NestedResourceScope = Partial<
  Record<(typeof NESTED_RESOURCE_SCOPE_KEYS)[number], string>
>

/** Adds the nested target to the admitted scope; a key already granted never moves to another resource. */
function narrowResourceScope(
  granted: DelegatedPrincipal['resourceScope'],
  target: NestedResourceScope
): NonNullable<DelegatedPrincipal['resourceScope']> {
  const scope = { ...granted }
  for (const key of NESTED_RESOURCE_SCOPE_KEYS) {
    const value = target[key]
    if (value === undefined) continue
    if (!value.trim() || (scope[key] !== undefined && scope[key] !== value)) {
      throw new OrchestrationError(
        'forbidden',
        'Nested operation cannot move its delegated resource scope'
      )
    }
    scope[key] = value
  }
  return Object.freeze(scope)
}

/**
 * Nested domain reads keep the admitted actor, resource restrictions, workspace, and expiry.
 * A nested operation bound to one resource names it in `resourceScope`, as the executor and
 * Chat tool paths do when they mint a principal for that resource.
 */
export function bindCopilotWorkspaceOperation<P extends Principal>(
  principal: P,
  workspaceId: string,
  sourceAudiences: readonly string[],
  useCase: Pick<OperationUseCase<ApplicationOperation, unknown, unknown>, 'delegationAudience'>,
  resourceScope?: NestedResourceScope
): P {
  if (principal.kind !== 'delegated' || principal.serviceId !== 'copilot') return principal
  if (
    !isCopilotWorkspaceInvocation(principal) ||
    principal.workspaceId !== workspaceId ||
    !sourceAudiences.includes(principal.audience) ||
    !useCase.delegationAudience
  ) {
    throw new OrchestrationError(
      'forbidden',
      'Nested operation requires the current workspace invocation'
    )
  }
  const derived = {
    ...principal,
    audience: useCase.delegationAudience,
    ...(resourceScope
      ? { resourceScope: narrowResourceScope(principal.resourceScope, resourceScope) }
      : {}),
  }
  const secretAuthority = ADMITTED.get(principal)
  if (derived.kind === 'delegated' && secretAuthority)
    markCopilotWorkspaceInvocation(derived, secretAuthority)
  return derived
}
