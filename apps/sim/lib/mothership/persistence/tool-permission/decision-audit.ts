import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import {
  TOOL_PERMISSION_DECISION,
  type ToolPermissionDecision,
} from '@/lib/mothership/persistence/tool-permission'

/** A person's answer to a tool call a chat asked to make. */
interface DecidedToolCall {
  run: {
    id: string
    chatId: string
    userId: string
    workspaceId: string | null
    organizationId: string | null
  }
  call: { toolCallId: string; toolName: string; executableName?: string | null }
  decision: ToolPermissionDecision
  /** Whether later calls of the tool will run unasked. */
  remembered: boolean
}

/** Records who allowed or refused the call, never what it was asked to do. */
export function recordToolPermissionDecisionAudit({
  run,
  call,
  decision,
  remembered,
}: DecidedToolCall): void {
  recordAudit({
    workspaceId: run.workspaceId,
    actorId: run.userId,
    action: AuditAction.TOOL_PERMISSION_DECIDED,
    resourceType: AuditResourceType.TOOL,
    resourceId: call.executableName ?? call.toolName,
    resourceName: call.toolName,
    description: `${decision === TOOL_PERMISSION_DECISION.skip ? 'Refused' : 'Allowed'} ${call.toolName} for a chat`,
    metadata: {
      decision,
      remembered,
      toolName: call.toolName,
      toolCallId: call.toolCallId,
      chatId: run.chatId,
      runId: run.id,
      ...(!run.workspaceId && run.organizationId ? { organizationId: run.organizationId } : {}),
    },
  })
}
