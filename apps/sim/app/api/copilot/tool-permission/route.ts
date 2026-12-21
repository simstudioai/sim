import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { copilotToolPermissionContract } from '@/lib/api/contracts/copilot'
import { parseRequest, validationErrorResponse } from '@/lib/api/server'
import { isCopilotToolPermissionsEnabled } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { ringDesktopInbox } from '@/lib/desktop/executor/doorbell'
import {
  getAsyncToolCall,
  getRunSegment,
  recordToolPermissionDecision,
} from '@/lib/mothership/async-runs/repository'
import { isStandInChat } from '@/lib/mothership/chat/stand-in'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import {
  publishToolPermissionDecision,
  TOOL_PERMISSION_DECISION,
  type ToolPermissionDecision,
} from '@/lib/mothership/persistence/tool-permission'
import { toolApprovalKey } from '@/lib/mothership/persistence/tool-permission/approval-key'
import {
  addAutoAllowedTool,
  addChatAutoAllowedTool,
} from '@/lib/mothership/persistence/tool-permission/auto-allow'
import {
  authenticateCopilotRequestSessionOnly,
  createInternalServerErrorResponse,
  createNotFoundResponse,
  createRequestTracker,
  createUnauthorizedResponse,
} from '@/lib/mothership/request/http'
import { withIncomingWorkerSpan } from '@/lib/mothership/request/otel'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'

const logger = createLogger('CopilotToolPermissionAPI')

interface DecisionResult {
  toolCallId: string
  decision: ToolPermissionDecision
  applied: boolean
}

/**
 * Records one prompt answer and wakes the orchestrator waiting on it.
 *
 * Returns the decision that is actually in force: when this call lost the race
 * to another tab, the already-persisted answer wins and `applied` is false, so
 * the caller's UI can settle on what really happened.
 */
async function applyDecision(
  toolCallId: string,
  decision: ToolPermissionDecision,
  userId: string
): Promise<DecisionResult | null> {
  const existing = await getAsyncToolCall(toolCallId).catch((err) => {
    logger.warn('Failed to fetch async tool call', { toolCallId, error: getErrorMessage(err) })
    return null
  })
  if (!existing || existing.assistantAction) return null

  const run = await getRunSegment(existing.runId).catch((err) => {
    logger.warn('Failed to fetch run segment', {
      runId: existing.runId,
      error: getErrorMessage(err),
    })
    return null
  })
  if (!run || run.userId !== userId) return null

  const claimed = await recordToolPermissionDecision(toolCallId, decision)
  if (!claimed) {
    // Someone already answered. Report their decision rather than pretending
    // ours took effect, and do not republish: the waiter has been woken.
    return existing.permissionDecision
      ? { toolCallId, decision: existing.permissionDecision, applied: false }
      : null
  }

  /**
   * permission-group-enforced: copilot.tool_auto_approval — nothing durable is
   * written when the group withholds it. The decision itself stands — this call
   * runs the tool the user just allowed — only the memory of it is refused, so
   * the next call prompts again. Not a 403: the answer to *this* prompt was
   * legitimate, and failing the request would strand the waiting orchestrator.
   *
   * A failed lookup reads as withheld for the same reason, rather than throwing
   * past the publish below. The row is already claimed by the time this runs,
   * so an exception here answers 500 while leaving the decision unpublished —
   * and the retry lands on the already-answered branch, which deliberately does
   * not republish, so the turn waits out its permission timeout over a database
   * hiccup. Withholding is also the fail-closed reading of the capability: the
   * always-allow is simply not remembered, and the user is asked again.
   */
  const workspaceId = run.workspaceId
  const mayRemember = workspaceId
    ? !(await isStandInChat(run.chatId)
        .then((standIn) =>
          isWorkspaceCapabilityWithheld(userId, workspaceId, 'copilot.tool_auto_approval', {
            /** An always-allow in a chat a stand-in turn ran in counts no grants, as its turns do. */
            grants: !standIn,
          })
        )
        .catch((err) => {
          logger.warn('Could not resolve the tool auto-approval capability; not remembering', {
            toolCallId,
            error: getErrorMessage(err),
          })
          return true
        }))
    : true

  // Best-effort: failing to remember the preference must not block the tool the
  // user just allowed. Worst case they get prompted again next time.
  /** Whether later calls of the tool will run unasked. */
  let remembered = false
  if (!mayRemember) {
    logger.info('Not persisting an always-allow decision withheld by permission group', {
      toolCallId,
      toolName: claimed.toolName,
    })
  } else if (decision === TOOL_PERMISSION_DECISION.always_allow) {
    try {
      await addAutoAllowedTool(userId, toolApprovalKey(claimed.toolName))
      remembered = true
    } catch (err) {
      logger.error('Failed to persist always-allow preference', {
        toolCallId,
        toolName: claimed.toolName,
        error: getErrorMessage(err),
      })
    }
  } else if (decision === TOOL_PERMISSION_DECISION.allow_chat && run.chatId) {
    try {
      await addChatAutoAllowedTool(run.chatId, toolApprovalKey(claimed.toolName))
      remembered = true
    } catch (err) {
      logger.error('Failed to persist chat-scoped allow preference', {
        toolCallId,
        chatId: run.chatId,
        toolName: claimed.toolName,
        error: getErrorMessage(err),
      })
    }
  }

  recordAudit({
    workspaceId,
    actorId: userId,
    action: AuditAction.TOOL_PERMISSION_DECIDED,
    resourceType: AuditResourceType.TOOL,
    resourceId: claimed.executableName ?? claimed.toolName,
    resourceName: claimed.toolName,
    description: `${decision === TOOL_PERMISSION_DECISION.skip ? 'Refused' : 'Allowed'} ${claimed.toolName} for a chat`,
    metadata: {
      decision,
      remembered,
      toolName: claimed.toolName,
      toolCallId,
      chatId: run.chatId,
      runId: run.id,
      ...(!workspaceId && run.organizationId ? { organizationId: run.organizationId } : {}),
    },
  })

  publishToolPermissionDecision({
    toolCallId,
    decision,
    toolName: claimed.toolName,
    decidedAt: claimed.permissionDecidedAt?.toISOString(),
  })
  // A bound device lists the call for approval; the answer turns it into a call or drops it.
  if (run.desktopDeviceId) ringDesktopInbox(run.desktopDeviceId, 'approval')

  return { toolCallId, decision, applied: true }
}

// POST /api/copilot/tool-permission — the user's answer to one or more
// "Allow / Always allow / Skip" prompts. Batched so answering several
// simultaneous prompts at once is a single round trip.
export const POST = withRouteHandler((req: NextRequest) => {
  const tracker = createRequestTracker()

  return withIncomingWorkerSpan(
    req.headers,
    TraceSpan.CopilotToolPermissionDecide,
    { [TraceAttr.RequestId]: tracker.requestId },
    async (span) => {
      try {
        // Nothing can legitimately be awaiting a decision while the feature is
        // off, so close the endpoint rather than letting it write decisions
        // onto rows no orchestrator is waiting on.
        if (!isCopilotToolPermissionsEnabled) {
          return createNotFoundResponse('Tool permissions are not enabled')
        }

        const { userId: authenticatedUserId, isAuthenticated } =
          await authenticateCopilotRequestSessionOnly()

        if (!isAuthenticated || !authenticatedUserId) {
          return createUnauthorizedResponse()
        }

        const parsed = await parseRequest(
          copilotToolPermissionContract,
          req,
          {},
          {
            validationErrorResponse: (error) =>
              validationErrorResponse(
                error,
                `Invalid request data: ${error.issues.map((e) => e.message).join(', ')}`
              ),
          }
        )
        if (!parsed.success) return parsed.response

        const { decisions } = parsed.data.body
        span.setAttributes({
          [TraceAttr.UserId]: authenticatedUserId,
          [TraceAttr.CopilotAsyncToolIdsCount]: decisions.length,
        })

        const results: DecisionResult[] = []
        for (const { toolCallId, decision } of decisions) {
          const result = await applyDecision(toolCallId, decision, authenticatedUserId)
          if (result) results.push(result)
        }

        if (results.length === 0) {
          return createNotFoundResponse('No matching tool calls found')
        }

        return NextResponse.json({ success: true, results })
      } catch (error) {
        logger.error('Unexpected error:', {
          requestId: tracker.requestId,
          duration: tracker.getDuration(),
          error: getErrorMessage(error, 'Unknown error'),
          stack: error instanceof Error ? error.stack : undefined,
        })
        return createInternalServerErrorResponse(getErrorMessage(error, 'Internal server error'))
      }
    }
  )
})
