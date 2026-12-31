import {
  type BoundWorkflowExecutionDelegatedPrincipal,
  type DelegatedPrincipal,
  EXECUTOR_DELEGATION_TTL_MS,
  type ExecutorGovernedSubject,
  type ExecutorOrganizationDelegatedPrincipal,
  resolvePrincipalSubject,
} from '@sim/auth/principal'
import { generateId } from '@sim/utils/id'
import { bindInternalExecutorDelegation } from '@/lib/auth/internal-delegation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { MANAGED_MCP_DELEGATION_AUDIENCE } from '@/lib/credentials/application/authorization'
import { resolveRunPerson } from '@/lib/internal/principals/run-person'
import type { RunPersonProof } from '@/lib/internal/principals/run-person-claim'
import { ExecutorDelegationOriginRequiredError } from '@/lib/internal/tool-operations/identity-faults'
import {
  internalToolHoldsGrants,
  type InternalToolOperationContext,
} from '@/lib/internal/tool-operations/types'
import { MCP_SERVER_DELEGATION_AUDIENCE } from '@/lib/mcp/application/authorization'
import { loadActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import type { ExecutorDelegationOrigin } from '@/executor/types'

export function resolveExecutorOriginSubject(origin: ExecutorDelegationOrigin): string | undefined {
  const principalSubject = origin.principal ? resolvePrincipalSubject(origin.principal) : null
  if (principalSubject?.kind === 'external_user' && origin.subjectUserId) {
    throw new Error('External workflow subjects cannot be represented as Sim users')
  }
  if (!principalSubject && origin.principal && origin.subjectUserId) {
    throw new Error('Actorless workflow principals cannot be represented as Sim users')
  }
  if (
    principalSubject?.kind === 'sim_user' &&
    origin.subjectUserId &&
    origin.subjectUserId !== principalSubject.userId
  ) {
    throw new Error('Executor subject does not match its workflow principal')
  }

  const subjectUserId =
    principalSubject?.kind === 'sim_user' ? principalSubject.userId : origin.subjectUserId
  if (!subjectUserId && !origin.principal) throw new Error('Authentication required')
  return subjectUserId
}

/**
 * Binds an executor delegation origin to a delegated principal in-process,
 * without minting and re-verifying a delegation JWT. The underlying binding
 * still re-validates the workflow and deployment context, so trust matches the
 * wire path minus the signature check, which proves nothing in-process.
 */
export async function createExecutorPrincipalFromDelegationOrigin(
  origin: ExecutorDelegationOrigin,
  audience: string,
  options: {
    resourceScope?: DelegatedPrincipal['resourceScope']
    expiresAt?: Date
    compatibilityActorUserId?: string
    governedSubject?: ExecutorGovernedSubject
  } = {}
) {
  // A workspace chat outside any workflow reaches here with no workflowId despite the type.
  if (typeof origin.workflowId !== 'string' || !origin.workflowId.trim()) {
    throw new ExecutorDelegationOriginRequiredError()
  }
  const { resourceScope, expiresAt, compatibilityActorUserId, governedSubject } = options
  const subjectUserId = resolveExecutorOriginSubject(origin)
  const issuedAt = new Date()
  return bindInternalExecutorDelegation(
    {
      serviceId: 'executor',
      ...(subjectUserId ? { subjectUserId } : {}),
      workflowId: origin.workflowId,
      ...(origin.executionId ? { executionId: origin.executionId } : {}),
      ...(origin.principal ? { principal: origin.principal } : {}),
      ...(origin.currentWorkflow ? { currentWorkflow: origin.currentWorkflow } : {}),
      delegationId: generateId(),
      issuedAt,
      expiresAt: expiresAt ?? new Date(issuedAt.getTime() + EXECUTOR_DELEGATION_TTL_MS),
    },
    {
      audience,
      ...(resourceScope ? { resourceScope } : {}),
      ...(!subjectUserId && compatibilityActorUserId ? { compatibilityActorUserId } : {}),
      ...(governedSubject ? { governedSubject } : {}),
    }
  )
}

export interface CreateExecutorPrincipalFromExecutionContextInput {
  context: InternalToolOperationContext
  audience: string
  resourceScope?: DelegatedPrincipal['resourceScope']
  expiresAt?: Date
}

export async function createExecutorPrincipalFromExecutionContext({
  context,
  audience,
  resourceScope,
  expiresAt,
}: CreateExecutorPrincipalFromExecutionContextInput) {
  const origin = context.executorDelegationOrigin
  if (!origin) throw new ExecutorDelegationOriginRequiredError()
  const isMcpAudience =
    audience === MCP_SERVER_DELEGATION_AUDIENCE || audience === MANAGED_MCP_DELEGATION_AUDIENCE
  return createExecutorPrincipalFromDelegationOrigin(origin, audience, {
    resourceScope:
      isMcpAudience && context.mcpBlockId
        ? { ...resourceScope, mcpBlockId: context.mcpBlockId }
        : resourceScope,
    expiresAt,
    compatibilityActorUserId: context.userId,
    /** Present only inside a run's tool loop, which resolved it from the run's own metadata. */
    ...(context.governedUserId !== undefined
      ? {
          governedSubject: {
            userId: context.governedUserId,
            holdsGrants:
              context.governedUserId !== null &&
              internalToolHoldsGrants(context, context.governedUserId),
          },
        }
      : {}),
  })
}

/** A workflow run outside an organization workspace has no organization to act in. */
class ExecutorOrganizationRequiredError extends OrchestrationError {
  constructor() {
    super('forbidden', 'This tool is available only in workflows that belong to an organization')
  }
}

/**
 * Organization authority for a workflow run, acting as the run's person as {@link resolveRunPerson}
 * finds them under the operation's own policy of which proofs it `accepts`. The executor delegation
 * is bound first, so the workflow, run and deployment are re-validated as for any executor call; a
 * run without a person (a schedule, a workspace API key or another webhook) fails with
 * {@link PrincipalSubjectUserRequiredError} instead of borrowing anyone. The organization is the
 * workspace's own, never tool input.
 */
export async function createExecutorOrganizationPrincipal({
  context,
  audience,
  accepts,
  bound: alreadyBound,
}: {
  context: InternalToolOperationContext
  audience: string
  accepts: readonly RunPersonProof[]
  /**
   * The run's delegation, when the caller bound it for `context` and `audience` already. The two
   * principals then share one `delegationId`, which ties the person to that same binding.
   */
  bound?: BoundWorkflowExecutionDelegatedPrincipal
}): Promise<ExecutorOrganizationDelegatedPrincipal> {
  const origin = context.executorDelegationOrigin
  if (
    alreadyBound &&
    (alreadyBound.audience !== audience ||
      alreadyBound.delegationContext.workflowId !== origin?.workflowId ||
      alreadyBound.delegationContext.executionId !== origin?.executionId)
  )
    throw new Error('A reused delegation must be bound for this run and audience')
  const bound =
    alreadyBound ?? (await createExecutorPrincipalFromExecutionContext({ context, audience }))
  const workspace = await loadActiveWorkspaceApplicationContext(bound.workspaceId)
  if (!workspace?.workspaceOrganizationId) throw new ExecutorOrganizationRequiredError()
  const organizationId = workspace.workspaceOrganizationId
  const { userId: subjectUserId } = await resolveRunPerson({
    bound,
    origin: origin ?? {},
    organizationId,
    accepts,
  })
  const { workflowId, executionId } = bound.delegationContext
  return {
    kind: 'organization_delegated',
    serviceId: 'executor',
    organizationId,
    subjectUserId,
    delegationId: bound.delegationId,
    audience,
    issuedAt: bound.issuedAt,
    expiresAt: bound.expiresAt,
    resourceScope: {
      workflowId,
      workspaceId: bound.workspaceId,
      ...(executionId ? { executionId } : {}),
    },
    delegationContext: bound.delegationContext,
  }
}
