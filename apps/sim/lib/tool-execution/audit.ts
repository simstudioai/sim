import {
  AuditAction,
  type AuditLogParams,
  AuditResourceType,
  recordAudit,
  recordAuditRollup,
} from '@sim/audit'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isNonIntegrationTool } from '@/lib/integrations/tool-catalog'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'
import { resolveToolCallAuditAttribution } from '@/lib/tool-execution/audit-attribution'
import { isCustomTool } from '@/executor/constants'

const logger = createLogger('ToolExecutionAudit')

/** Writes to a workflow's own memory in Sim, which its block does not mark as acting on Sim. */
const MEMORY_WRITE_TOOL_IDS: ReadonlySet<string> = new Set(['memory_add', 'memory_delete'])

/** An integration write that was sent, by a workflow run or a chat turn. */
export interface SentToolWrite {
  toolId: string
  toolName: string
  credentialId?: string
  context: InternalToolOperationContext
}

/**
 * Whether `toolId` acts outside Sim by its own definition. A tool that writes to Sim is audited by
 * the use case it calls, and one that runs a workspace's own code declares no effect to report.
 */
function actsOnIntegration(toolId: string): boolean {
  return (
    !isCustomTool(toolId) && !isNonIntegrationTool(toolId) && !MEMORY_WRITE_TOOL_IDS.has(toolId)
  )
}

/**
 * Records one integration write as `tool.executed`, whether or not it succeeded: a write the
 * provider rejected may have partly applied. Repeats within a run merge into one row; each chat
 * call keeps its own. The inputs, output and error text are never recorded. Never throws.
 */
export function recordSentToolWrite(
  { toolId, toolName, credentialId, context }: SentToolWrite,
  status: 'succeeded' | 'failed'
): void {
  try {
    if (!actsOnIntegration(toolId)) return
    const attribution = resolveToolCallAuditAttribution(context)
    const inRun =
      !context.copilotToolExecution || Boolean(context.executorDelegationOrigin?.principal)
    const shared = {
      toolId,
      status,
      effect: 'write',
      ...(credentialId ? { credentialId } : {}),
      ...(inRun ? { workflowId: context.workflowId, executionId: context.executionId } : {}),
      ...(context.chatId ? { chatId: context.chatId } : {}),
      ...(context.runId ? { runId: context.runId } : {}),
      ...(!context.workspaceId && context.organizationId
        ? { organizationId: context.organizationId }
        : {}),
      ...(attribution ? { actor: attribution.actor } : {}),
    }
    const outcome = status === 'failed' ? ' (failed)' : ''
    const entry: AuditLogParams = {
      workspaceId: context.workspaceId ?? null,
      actorId: attribution?.actorId ?? null,
      actorName: attribution ? attribution.actorName : 'Workflow execution',
      action: AuditAction.TOOL_EXECUTED,
      resourceType: AuditResourceType.TOOL,
      resourceId: toolId,
      resourceName: toolName,
      description: `Ran ${toolName}${outcome}`,
      metadata: {
        ...shared,
        ...(context.toolCallId ? { toolCallId: context.toolCallId } : {}),
      },
    }
    if (!inRun) {
      recordAudit(entry)
      return
    }
    recordAuditRollup({
      key: JSON.stringify(shared),
      params: entry,
      rollupMetadata: shared,
      counters: {},
      identifiers: { toolCallId: context.toolCallId },
      describe: ({ entries }) => `Ran ${toolName} ${entries} times${outcome}`,
    })
  } catch (error) {
    logger.error('Failed to record tool execution', { toolId, error: getErrorMessage(error) })
  }
}
