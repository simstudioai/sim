import {
  type DelegatedPrincipal,
  EXECUTOR_DELEGATION_TTL_MS,
  type ExecutorGovernedSubject,
  type ExecutorOrganizationDelegatedPrincipal,
  requirePrincipalSubjectUserId,
  resolvePrincipalSubject,
} from '@sim/auth/principal'
import { generateId } from '@sim/utils/id'
import { bindInternalExecutorDelegation } from '@/lib/auth/internal-delegation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { MANAGED_MCP_DELEGATION_AUDIENCE } from '@/lib/credentials/application/authorization'
import { requireSlackAskerUserId } from '@/lib/internal/principals/slack-asker'
import { requireActableMember } from '@/lib/internal/principals/standing'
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

/**
 * A run resumed by someone other than the person who started it. Organization reads act as that
 * person, so a resume by another member or a workspace API key cannot steer them.
 */
class ExecutorResumedByAnotherError extends OrchestrationError {
  constructor() {
    super(
      'forbidden',
      'This tool acts as the person who started the run, and this run was resumed by someone else'
    )
  }
}

/** A deployed chat's run resumed by hand, which is refused whoever resumed it, as for a Slack run. */
class ExecutorChatResumedByHandError extends OrchestrationError {
  constructor() {
    super(
      'forbidden',
      'This tool acts as the person chatting, and it cannot act as them after someone resumes the run by hand'
    )
  }
}

/** A deployed chat whose visitor Sim does not know: any chat without SSO access. */
class ExecutorChatVisitorUnknownError extends OrchestrationError {
  constructor() {
    super(
      'forbidden',
      'This acts as the person chatting, and this chat does not know who that is. It works only in chats with SSO access, for visitors signed in to Sim with a verified email.'
    )
  }
}

/** A workflow run outside an organization workspace has no organization to act in. */
class ExecutorOrganizationRequiredError extends OrchestrationError {
  constructor() {
    super('forbidden', 'This tool is available only in workflows that belong to an organization')
  }
}

/**
 * Organization authority for a workflow run, acting as the run's person: the Sim user who started
 * it, or the member who asked a customer's Slack bot. The executor delegation is bound first, so
 * the workflow, run and deployment are re-validated as for any executor call; a run without a
 * person (a schedule, a workspace API key, another webhook or a chat sender) fails with
 * {@link PrincipalSubjectUserRequiredError} instead of borrowing anyone. The organization is the
 * workspace's own, never tool input. A Slack asker or chat visitor must pass
 * {@link requireActableMember} on every call; the run's own person already passed the ban and
 * suspension gate wherever the run was admitted or resumed.
 *
 * `actAsChatVisitor` also lets a deployed chat's run act as its signed-in visitor. Each operation
 * opts in, because the workflow's author chooses what the run does with that person's access.
 */
export async function createExecutorOrganizationPrincipal({
  context,
  audience,
  actAsChatVisitor = false,
}: {
  context: InternalToolOperationContext
  audience: string
  actAsChatVisitor?: boolean
}): Promise<ExecutorOrganizationDelegatedPrincipal> {
  const bound = await createExecutorPrincipalFromExecutionContext({ context, audience })
  const workspace = await loadActiveWorkspaceApplicationContext(bound.workspaceId)
  if (!workspace?.workspaceOrganizationId) throw new ExecutorOrganizationRequiredError()
  const organizationId = workspace.workspaceOrganizationId
  const { principal, resumedBy, slackAsk, chatVisitorUserId } =
    context.executorDelegationOrigin ?? {}
  const subject = resolvePrincipalSubject(bound)
  let subjectUserId: string
  /** Names a person the run acts as without their own sign-in, who must still be actable. */
  let borrowed: string | undefined
  if (subject?.kind === 'external_user' && subject.provider === 'slack') {
    if (resumedBy) throw new ExecutorResumedByAnotherError()
    subjectUserId = await requireSlackAskerUserId(subject, slackAsk, {
      workspaceId: bound.workspaceId,
      organizationId,
    })
    borrowed = 'The person asking'
  } else if (actAsChatVisitor && principal?.kind === 'system' && principal.serviceId === 'chat') {
    if (resumedBy) throw new ExecutorChatResumedByHandError()
    if (!chatVisitorUserId) throw new ExecutorChatVisitorUnknownError()
    subjectUserId = chatVisitorUserId
    borrowed = 'The person chatting'
  } else {
    // actorless-unsupported: organization reads act as the run's person; a run without one is refused with subject_user_required, never given another member's access.
    subjectUserId = requirePrincipalSubjectUserId(bound)
    if (resumedBy && resumedBy.subjectUserId !== subjectUserId)
      throw new ExecutorResumedByAnotherError()
  }
  if (borrowed) await requireActableMember(subjectUserId, organizationId, borrowed)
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
