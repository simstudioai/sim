import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { LRUCache } from 'lru-cache'
import { type NextRequest, NextResponse } from 'next/server'
import { copilotToolExecuteInternalBodySchema } from '@/lib/api/contracts/copilot'
import { validationErrorResponse } from '@/lib/api/server'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getRunSecretAuthority } from '@/lib/mothership/async-runs/repository'
import { loadChatPolicy } from '@/lib/mothership/chat/policy'
import { toolResultForModel } from '@/lib/mothership/chat/sim-key-redaction'
import { prepareCopilotEnvironmentContext } from '@/lib/mothership/environment-context'
import type { ChatPolicy } from '@/lib/mothership/generated/chat-policy'
import { MothershipStreamV1ToolOutcome } from '@/lib/mothership/generated/mothership-stream-v1'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import { checkInternalApiKey } from '@/lib/mothership/request/http'
import { withIncomingWorkerSpan } from '@/lib/mothership/request/otel'
import {
  describeWithholdingCause,
  inspectToolResultForCopilot,
  measureWithheldContent,
  projectToolErrorMessageForCopilot,
} from '@/lib/mothership/request/tools/resolved-secret-result'
import { handleResourceSideEffects } from '@/lib/mothership/request/tools/resources'
import type { ToolCallResult } from '@/lib/mothership/request/types'
import { NO_SECRET_AUTHORITY, type TurnSecretAuthority } from '@/lib/mothership/secret-mount-policy'
import { ensureHandlersRegistered, toolRequiresApprovalLane } from '@/lib/mothership/tool-executor'
import { executeTool } from '@/lib/mothership/tool-executor/executor'
import { TOOL_EFFECT_PHASE } from '@/lib/mothership/tool-executor/types'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('CopilotToolExecuteInternalAPI')

/**
 * In-band calls are stateless one-offs, but the turn they serve is not: secret
 * provenance activated by one tool call must stay visible to the next call's
 * egress projection, exactly as the request-lifecycle registry accumulates
 * across a turn. Keyed by the turn (messageId) so one background lane shares
 * one registry; idle-evicted since nothing signals turn end on this route.
 *
 * The turn's secret authority, which the worker's body cannot carry, is cached beside it
 * (see {@link getRunSecretAuthority}).
 */
const turnContextCache = new LRUCache<
  string,
  {
    registry: ResolvedSecretTraceRegistry
    secretAuthority: TurnSecretAuthority
    chatPolicy: ChatPolicy | null
  }
>({ max: 256, ttl: 10 * 60 * 1000, updateAgeOnGet: true })

/** The chat's policy could not be read, which is not the workspace's failure. */
class ChatPolicyUnavailableError extends Error {
  constructor(cause: unknown) {
    super('Chat policy could not be read', { cause })
  }
}

async function getTurnToolContext(
  userId: string,
  workspaceId: string | undefined,
  chatId: string | undefined,
  messageId: string | undefined,
  requestMode?: string,
  organizationId?: string
): Promise<{
  registry: ResolvedSecretTraceRegistry
  secretAuthority: TurnSecretAuthority
  chatPolicy: ChatPolicy | null
}> {
  const key = `${userId}\u0000${workspaceId ?? ''}\u0000${organizationId ?? ''}\u0000${chatId ?? ''}\u0000${messageId ?? ''}\u0000${requestMode ?? ''}`
  const hit = turnContextCache.get(key)
  if (hit) return hit
  /** A chat's policy never changes, so it is read once with the rest of the turn. */
  const [environmentContext, secretAuthority, chatPolicy] = await Promise.all([
    prepareCopilotEnvironmentContext(userId, workspaceId, {
      includeSecrets: requestMode !== 'assistant',
    }),
    chatId && messageId
      ? getRunSecretAuthority({ streamId: messageId, userId, chatId })
      : NO_SECRET_AUTHORITY,
    chatId
      ? loadChatPolicy(chatId).catch((cause: unknown) => {
          throw new ChatPolicyUnavailableError(cause)
        })
      : null,
  ])
  const entry = {
    registry: environmentContext.resolvedSecretTraceRegistry,
    secretAuthority,
    chatPolicy,
  }
  turnContextCache.set(key, entry)
  return entry
}

// POST /api/copilot/tools/execute — internal (worker → Sim) in-band execution of
// one sim-server tool announced on a LIVE mothership turn. This is what lets
// background (async) subagents — and the main lane while background agents are
// running — use sim-executed tools without a checkpoint pause: the worker calls here
// synchronously instead of parking the turn, and the tool runs through the
// same server tool router the resume driver uses. Trusted server-to-server
// only: the worker supplies the acting user, proven by the internal API secret.
//
// Results cross a model boundary here just as they do in the resume driver, so
// this route mirrors its provenance discipline: a per-call registry fork feeds
// the handler, the settled result is projected before it returns to the worker, and
// the fork is merged back only when the projection was safe and the fork
// stayed complete. Without this, every result crossed unprojected and every
// thrown error was replaced by the opaque "could not be returned safely"
// sentinel (the projection fails closed on a missing registry).
export const POST = withRouteHandler((request: NextRequest) =>
  withIncomingWorkerSpan(
    request.headers,
    TraceSpan.CopilotToolsExecuteInband,
    undefined,
    async (rootSpan) => {
      const authResult = checkInternalApiKey(request)
      if (!authResult.success) {
        return NextResponse.json(
          { success: false, error: authResult.error || 'Authentication failed' },
          { status: 401 }
        )
      }

      // boundary-raw-json: tolerant parse; validation happens via the contract schema below
      const body = await request.json().catch(() => ({}))
      const validation = copilotToolExecuteInternalBodySchema.safeParse(body)
      if (!validation.success) {
        return validationErrorResponse(validation.error, 'Invalid request body')
      }
      const {
        toolCallId,
        toolName,
        params,
        userId,
        workflowId,
        workspaceId,
        organizationId,
        chatId,
        messageId,
        parentToolCallId,
        userPermission,
        requestMode,
        assistantSearch,
        targetWorkspaceId,
      } = validation.data
      rootSpan.setAttributes({
        [TraceAttr.ToolName]: toolName,
        [TraceAttr.ToolCallId]: toolCallId,
        [TraceAttr.UserId]: userId,
      })

      /**
       * Cheap admission, before any work: this lane cannot hold an approval prompt. The
       * dispatch handler gates `requiresApproval` tools against a streaming context and a
       * decision row, then deliberately declines to dispatch anything the mothership marks
       * in-band — so a gated tool arriving here has no waiter behind it and would run on
       * consent nobody gave. Refuse instead, and let the mothership take the checkpoint lane
       * where the gate lives. Inert while copilot tool permissions are disabled, which keeps
       * enabling the flag from silently leaving background lanes ungated.
       */
      if (toolRequiresApprovalLane(toolName, params)) {
        logger.warn('Refusing an approval-gated tool on the in-band lane', {
          toolName,
          toolCallId,
          userId,
        })
        rootSpan.setAttributes({ [TraceAttr.ToolOutcome]: MothershipStreamV1ToolOutcome.error })
        return NextResponse.json({
          success: false,
          error: `${toolName} was not run: it requires user approval, and this lane cannot hold an approval prompt. Dispatch it on the checkpoint lane instead.`,
          output: { resultWithheld: true, effect: TOOL_EFFECT_PHASE.notAttempted },
        })
      }

      let toolRegistry: ResolvedSecretTraceRegistry
      let turnRegistry: ResolvedSecretTraceRegistry
      let secretAuthority: TurnSecretAuthority
      let chatPolicy: ChatPolicy | null
      try {
        const turn = await getTurnToolContext(
          userId,
          workspaceId,
          chatId,
          messageId,
          requestMode,
          organizationId
        )
        turnRegistry = turn.registry
        secretAuthority = turn.secretAuthority
        chatPolicy = turn.chatPolicy
        toolRegistry = turnRegistry.forkForInputPaths([])
      } catch (err) {
        if (err instanceof ChatPolicyUnavailableError) {
          logger.error('Chat policy unavailable; refusing the call', {
            toolName,
            toolCallId,
            chatId,
            error: getErrorMessage(err.cause),
          })
          rootSpan.setAttributes({ [TraceAttr.ToolOutcome]: MothershipStreamV1ToolOutcome.error })
          return NextResponse.json({
            success: false,
            error: `${toolName} was not run: what this chat may do could not be read. Try again.`,
            output: { resultWithheld: true, effect: TOOL_EFFECT_PHASE.notAttempted },
          })
        }
        /**
         * Without a catalog the projection can vouch for nothing, so every result this call
         * could produce would be withheld. Running the tool anyway was the worst of both
         * outcomes: the side effect happened and the caller got an opaque sentinel that named
         * neither the cause nor whether anything had changed. Refusing before dispatch is
         * both truthful and the only answer that leaves nothing behind.
         *
         * The cause is almost always the workspace itself — a deleted or inaccessible id
         * reaching this lane — which is actionable, so it is reported rather than swallowed.
         */
        logger.error('In-band egress registry unavailable; refusing the call', {
          toolName,
          toolCallId,
          userId,
          workspaceId,
          error: getErrorMessage(err),
        })
        rootSpan.setAttributes({ [TraceAttr.ToolOutcome]: MothershipStreamV1ToolOutcome.error })
        /**
         * The thrown reason stays in the log. It is an environment or database failure that
         * nothing here can project — the catalog it needed is the very thing that is missing —
         * so this is the one message on this route that must be fixed text. The workspace id
         * is echoed because the caller supplied it, and it is what makes this actionable.
         */
        return NextResponse.json({
          success: false,
          error: workspaceId
            ? `${toolName} was not run: its workspace (${workspaceId}) could not be resolved. Check that the workspace exists and is accessible before retrying.`
            : `${toolName} was not run: its execution environment could not be resolved.`,
          output: { resultWithheld: true, effect: TOOL_EFFECT_PHASE.notAttempted },
        })
      }

      try {
        // The relay's comprehensive dispatcher: registry handlers (VFS
        // glob/read/grep, function execute, ...) plus the server tool router
        // fallback — the plain server-tool adapter alone rejects VFS tools
        // with "Unknown server tool".
        await ensureHandlersRegistered()
        const result = await executeTool(toolName, params, {
          userId,
          workflowId: workflowId ?? '',
          workspaceId,
          organizationId,
          chatId,
          messageId,
          toolCallId,
          parentToolCallId,
          userPermission,
          copilotToolExecution: true,
          copilotInteractionMode: 'interactive',
          requestMode,
          assistantSearch,
          targetWorkspaceId,
          resolvedSecretTraceRegistry: toolRegistry,
          secretMountPolicy: secretAuthority.secretMountPolicy,
          secretActorUserId: secretAuthority.secretActorUserId,
          chatPolicy,
        })
        const projection = inspectToolResultForCopilot(result, toolRegistry, toolName)
        const projected = projection.result
        if (projection.safe && toolRegistry.isComplete()) {
          turnRegistry.mergeToolCallRegistry(toolRegistry)
        }
        if (!projection.safe) {
          /**
           * Reported on its own rather than folded into the failure branch below: a withheld
           * SUCCESS keeps `projected.success` true, so gating on failure meant the one case
           * that leaves no other trace — the model reads a bare success — was also the one
           * case whose cause was never written down.
           */
          logger.warn('In-band tool result withheld by egress projection', {
            toolName,
            toolCallId,
            runtimeSucceeded: result.success,
            ...describeWithholdingCause(projection.cause),
            ...measureWithheldContent(result),
          })
        }
        if (!projected.success) {
          logger.warn('In-band tool execution failed', {
            toolName,
            toolCallId,
            error: projected.error,
            runtimeSucceeded: result.success,
            projectionSafe: projection.safe,
          })
        }
        if (result.success && chatId) {
          // Persist created/deleted resources on the chat (file chips, table
          // links) exactly like the resume driver does. No live event sink
          // exists for an out-of-band route, so chips surface from the
          // persisted chat resources rather than a mid-turn push. Side effects
          // read the raw result; only model-facing content is projected.
          const asToolResult = { success: result.success, output: result.output } as ToolCallResult
          await handleResourceSideEffects(
            toolName,
            params,
            asToolResult,
            { success: projected.success, output: projected.output } as ToolCallResult,
            chatId,
            undefined,
            () => false
          ).catch((err) => {
            logger.warn('In-band resource side effects failed', {
              toolName,
              toolCallId,
              error: getErrorMessage(err),
            })
          })
        }
        /**
         * The response IS the model-facing channel on this lane — the worker relays it straight into
         * the turn — so it carries the same projection the resume lane's
         * `getToolCallTerminalData` produces, not the raw handler output. Without this,
         * `generate_api_key`'s freshly minted plaintext key crossed to the model here while
         * the redaction held on the other lane. Every other tool is returned unchanged.
         */
        const modelOutput = toolResultForModel(toolName, projected.output)
        return NextResponse.json({
          success: projected.success,
          ...(modelOutput !== undefined ? { output: modelOutput } : {}),
          ...(projected.error ? { error: projected.error } : {}),
        })
      } catch (err) {
        const message = projectToolErrorMessageForCopilot(
          getErrorMessage(err),
          toolRegistry,
          toolName
        )
        logger.error('In-band tool execution threw', {
          toolName,
          toolCallId,
          error: getErrorMessage(err),
        })
        return NextResponse.json({ success: false, error: message }, { status: 500 })
      }
    }
  )
)
