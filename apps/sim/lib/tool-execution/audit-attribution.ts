import {
  type PrincipalAuditAttribution,
  resolvePrincipalAuditAttribution,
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
>

/**
 * Who the audit trail names for a tool call: what started the run it belongs to, or else the
 * person whose chat turn made it. A run nobody signed in for (a schedule, webhook, workspace API
 * key or chat visitor) executes and bills as the workspace's billed account, and a chat turn
 * answering someone Sim could not identify runs under a stand-in; neither did it, so both are
 * recorded without an actor id. Undefined when the context names neither a run nor a chat turn.
 */
export function resolveToolCallAuditAttribution(
  context: ToolCallAuditContext
): PrincipalAuditAttribution | undefined {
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
    : { actor, actorId: null, actorName: 'Unattributed chat turn' }
}
