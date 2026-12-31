import { AuditAction, type AuditActionType, AuditResourceType, recordAudit } from '@sim/audit'
import type { CredentialUserAuditEntry } from '@/lib/credentials/application/authorized-user-use-case'

interface AuditedDesktopCall {
  chatId: string
  workspaceId: string | null
  toolName: string
}

/**
 * One audit entry per action a desktop takes on a chat's behalf; never its arguments or output.
 * `deviceId` is absent for a call the chat view ran, whose desktop no run is bound to.
 */
export function desktopCallAudit(
  action: AuditActionType,
  input: { deviceId?: string; toolCallId: string },
  call: AuditedDesktopCall,
  description: string
): CredentialUserAuditEntry {
  return {
    workspaceId: call.workspaceId,
    action,
    resourceType: AuditResourceType.DESKTOP_DEVICE,
    resourceId: input.deviceId,
    description,
    metadata: { toolCallId: input.toolCallId, toolName: call.toolName, chatId: call.chatId },
  }
}

/** A desktop call the open chat view ran, and the chat run that made it. */
interface ChatViewDesktopCall {
  toolCallId: string
  toolName: string
  run: {
    id: string
    chatId: string
    userId: string
    workspaceId: string | null
    organizationId: string | null
  }
}

function recordChatViewCall(
  action: AuditActionType,
  { toolCallId, toolName, run }: ChatViewDesktopCall,
  description: string
): void {
  const entry = desktopCallAudit(action, { toolCallId }, { ...run, toolName }, description)
  recordAudit({
    ...entry,
    actorId: run.userId,
    metadata: {
      ...entry.metadata,
      runId: run.id,
      ...(!run.workspaceId && run.organizationId ? { organizationId: run.organizationId } : {}),
    },
  })
}

/** Records that the desktop took a call from the chat view, as a background claim records itself. */
export function recordChatViewDesktopClaim(call: ChatViewDesktopCall): void {
  recordChatViewCall(
    AuditAction.DESKTOP_TOOL_CALL_CLAIMED,
    call,
    `Desktop started ${call.toolName} for a chat`
  )
}

/** Records the result of a call the desktop took from the chat view. */
export function recordChatViewDesktopResult(call: ChatViewDesktopCall, status: string): void {
  recordChatViewCall(
    AuditAction.DESKTOP_TOOL_CALL_COMPLETED,
    call,
    `Desktop reported ${call.toolName} as ${status}`
  )
}
