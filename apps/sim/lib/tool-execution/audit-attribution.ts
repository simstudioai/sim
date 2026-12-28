import {
  type PrincipalAuditAttribution,
  resolvePrincipalAuditAttribution,
  UNATTRIBUTED_TURN_ACTOR_NAME,
} from '@sim/auth/principal'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'

/** What a tool call's trusted context says about who made it. */
export type ToolCallAuditContext = Pick<
  InternalToolOperationContext,
  | 'executorDelegationOrigin'
  | 'copilotToolExecution'
  | 'governedSubjectHoldsGrants'
  | 'userId'
  | 'chatId'
  | 'toolCallId'
  | 'callerPrincipal'
>

/**
 * Who the audit trail names for a tool call: the caller of a direct call, what started the run it
 * belongs to, or else the person whose chat turn made it. A run nobody signed in for (a schedule,
 * webhook, workspace API key or chat visitor) executes and bills as the workspace's billed
 * account, and a chat turn answering someone Sim could not identify runs under a stand-in; neither
 * did it, so both are recorded without an actor id. Undefined when the context names none of these.
 */
export function resolveToolCallAuditAttribution(
  context: ToolCallAuditContext
): PrincipalAuditAttribution | undefined {
  if (context.callerPrincipal) return resolvePrincipalAuditAttribution(context.callerPrincipal)
  const startedBy = context.executorDelegationOrigin?.principal
  if (startedBy) return resolvePrincipalAuditAttribution(startedBy)
  if (!context.copilotToolExecution || !context.userId || !context.toolCallId) return undefined

  const actor = {
    kind: 'delegated' as const,
    serviceId: 'copilot' as const,
    subjectUserId: context.userId,
    delegationId: `copilot-tool:${context.toolCallId}`,
    ...(context.chatId ? { chatId: context.chatId } : {}),
  }
  return context.governedSubjectHoldsGrants
    ? { actor, actorId: context.userId }
    : { actor, actorId: null, actorName: UNATTRIBUTED_TURN_ACTOR_NAME }
}

/** The trusted context of a call, as far as its audit entry names where it was made. */
export type AuditedToolCallContext = ToolCallAuditContext &
  Partial<
    Pick<
      InternalToolOperationContext,
      'workspaceId' | 'organizationId' | 'workflowId' | 'executionId' | 'runId'
    >
  >

/** Who made a tool call and where, the same for a call that was sent and one that was refused. */
export function describeToolCall(context: AuditedToolCallContext) {
  const { workspaceId, organizationId, workflowId, executionId, chatId, runId } = context
  const attribution = resolveToolCallAuditAttribution(context)
  const inRun =
    !context.callerPrincipal &&
    (!context.copilotToolExecution || Boolean(context.executorDelegationOrigin?.principal))
  return {
    inRun,
    workspaceId: workspaceId ?? null,
    actorId: attribution?.actorId ?? null,
    actorName: attribution ? attribution.actorName : 'Workflow execution',
    metadata: {
      ...(inRun ? { workflowId, executionId } : {}),
      ...(chatId ? { chatId } : {}),
      ...(runId ? { runId } : {}),
      ...(!workspaceId && organizationId ? { organizationId } : {}),
      ...(attribution ? { actor: attribution.actor } : {}),
    },
  }
}
