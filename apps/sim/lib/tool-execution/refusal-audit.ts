import { AuditAction, AuditResourceType, recordAccessDenied } from '@sim/audit'
import { createLogger } from '@sim/logger'
import {
  type AuditedToolCallContext,
  describeToolCall,
} from '@/lib/tool-execution/audit-attribution'
import {
  CustomToolsNotAllowedError,
  IntegrationNotAllowedError,
  McpToolsNotAllowedError,
  ModelNotAllowedError,
  ModelVendorNotAllowedError,
  ProviderNotAllowedError,
  SkillsNotAllowedError,
  ToolNotAllowedError,
} from '@/ee/access-control/utils/permission-check'

const logger = createLogger('ToolRefusalAudit')

export type ToolRefusalReason =
  /** The caller's permission group withholds the tool, its integration, or its model. */
  | 'PERMISSION_GROUP_CAPABILITY_BLOCKED'
  /** The block or agent running the call is limited to other operations of the MCP server. */
  | 'MCP_OPERATION_NOT_ALLOWED'
  /** The chat is limited to other tools. */
  | 'CHAT_TOOL_NOT_ALLOWED'
  /** The caller's role in the workspace is too low for the tool. */
  | 'INSUFFICIENT_WORKSPACE_ROLE'

interface ToolRefusal {
  toolId: string
  reason: ToolRefusalReason
  context: AuditedToolCallContext
}

/** Records a tool call Sim refused to run, against whoever the run, chat or request acts for. Never throws. */
export function recordToolRefusal({ toolId, reason, context }: ToolRefusal): void {
  try {
    const { inRun, metadata, ...call } = describeToolCall(context)
    const { workflowId, chatId, organizationId } = metadata
    const source = inRun ? { workflowId } : { chatId }
    recordAccessDenied({
      key: JSON.stringify([toolId, reason, source]),
      params: {
        ...call,
        action: AuditAction.ACCESS_DENIED,
        resourceType: AuditResourceType.TOOL,
        resourceId: toolId,
        description: `Refused to run the tool ${toolId}`,
        metadata: { toolId, reason, organizationId, ...source },
      },
      occurrenceMetadata: metadata,
    })
  } catch (error) {
    logger.error('Failed to record a refused tool call', { error, toolId })
  }
}

/** Records the call when `error` is a permission group's refusal of it, and nothing otherwise. */
export function recordPermissionGroupRefusal(
  error: unknown,
  call: Omit<ToolRefusal, 'reason'>
): void {
  const isRefusal =
    error instanceof ToolNotAllowedError ||
    error instanceof IntegrationNotAllowedError ||
    error instanceof McpToolsNotAllowedError ||
    error instanceof CustomToolsNotAllowedError ||
    error instanceof SkillsNotAllowedError ||
    error instanceof ModelNotAllowedError ||
    error instanceof ModelVendorNotAllowedError ||
    error instanceof ProviderNotAllowedError
  if (!isRefusal) return
  recordToolRefusal({ ...call, reason: 'PERMISSION_GROUP_CAPABILITY_BLOCKED' })
}
