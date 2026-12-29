import { AsyncLocalStorage } from 'node:async_hooks'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, omit, toRecord, toRecordOrNull } from '@sim/utils/object'
import {
  durableSecretProvenanceFromRegistry,
  importDurableSecretProvenance,
} from '@/lib/execution/durable-secret-provenance'
import type { AgentConversationSession } from '@/lib/memory/conversation-types'
import {
  AGENT_MEMORY_RETRIEVAL_TOOL_ID,
  type AgentMemoryRetrievalBinding,
} from '@/lib/memory/retrieval-tool-types'
import { projectToolResultForCopilot } from '@/lib/mothership/request/tools/resolved-secret-result'
import type { ToolExecutionResult } from '@/lib/mothership/tool-executor/types'
import {
  CHILD_EXECUTION_ID_OUTPUT_KEY,
  CHILD_TRACE_DISABLED_OUTPUT_KEY,
  isCustomTool,
} from '@/executor/constants'
import type { ExecutionTestHooks, MockedToolCall } from '@/executor/execution/types'
import type { ExecutionContext } from '@/executor/types'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { stripCloneSuffixes } from '@/executor/utils/subflow-node-id-codec'
import type { TokenUsageCost } from '@/providers/pricing'
import { isAbortError } from '@/providers/streaming-tool-loop-shared'
import { getPreparedProviderToolInputProvenance } from '@/providers/tool-input-provenance'
import { markOutsideToolOutput, toolOutputCost } from '@/providers/tool-output-cost'
import type { ProviderId } from '@/providers/types'
import { executeTool, type ExecuteToolOptions } from '@/tools'
import { getToolParams } from '@/tools/metadata'
import { normalizeToolId } from '@/tools/normalize'
import type { ToolResponse } from '@/tools/types'

export interface ProviderRuntimeContext {
  agentConversation?: AgentConversationSession
  agentMemoryContext?: { historyTokens?: number }
  agentMemoryRetrieval?: AgentMemoryRetrievalBinding
  conversationProvider?: { providerId: ProviderId; binding: string }
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
  /** Trusted server execution context inherited by model-emitted tool calls. */
  executionContext?: ExecutionContext
  /** Request-scoped provider wire ids mapped back to canonical tool registry ids. */
  toolIdByWireId?: ReadonlyMap<string, string>
  /** Failed canonical Function cost omitted from provider tool-result collections. */
  failedFunctionToolCost?: { total: number }
  /** Billed cost of this request's settled model steps and tool calls, charged if the run stops it. */
  settledCost?: TokenUsageCost
  /** The worst case of this request's model call under way, held in the run's `heldCallCost`. */
  heldCallCost?: number
}

export type ExecuteProviderToolOptions = ExecuteToolOptions

export interface ProviderToolExecutionResult {
  /** Original tool response retained for workflow outputs, traces, costs, files, and resources. */
  rawResponse: ToolResponse
  /** Copy safe to serialize into the next model request. */
  modelResponse: ToolResponse
}

const providerRuntimeContext = new AsyncLocalStorage<ProviderRuntimeContext | undefined>()
const logger = createLogger('ProviderRuntimeContext')

export function getProviderRuntimeContext(): ProviderRuntimeContext | undefined {
  return providerRuntimeContext.getStore()
}

export function runWithProviderRuntimeContext<T>(
  context: ProviderRuntimeContext | undefined,
  callback: () => T
): T {
  return providerRuntimeContext.run(context, callback)
}

function toProviderModelResponse(
  rawResponse: ToolResponse,
  projectedResponse: ToolExecutionResult
): ToolResponse {
  /**
   * `effect` is an input to the egress projection, not content — it reaches the model only as
   * the disclosure record that replaces withheld output. This split spreads every other field
   * through verbatim, so dropping it here is what keeps that true on the provider path too.
   */
  const {
    output: _output,
    error: _error,
    effect: _effect,
    ...functionalFields
  } = rawResponse as ToolResponse & { effect?: unknown }
  return {
    ...functionalFields,
    output: Object.hasOwn(projectedResponse, 'output')
      ? (projectedResponse.output as ToolResponse['output'])
      : {},
    ...(projectedResponse.error !== undefined ? { error: projectedResponse.error } : {}),
  }
}

/**
 * Drops a custom block's child-run handle from the copy bound for the model.
 *
 * The handle has to survive on `rawResponse`, which is what the tool-call record
 * (and therefore the trace span) is built from — but it is trace plumbing, and an
 * opaque execution id in a tool result reads to a model like data the tool
 * returned, which it may then quote back to the user. Applied at this single
 * split point because every provider's tool loop goes through here; there is no
 * other place both copies exist.
 */
function withoutChildTraceHandle(response: ToolResponse): ToolResponse {
  const output = response.output
  if (!isRecordLike(output)) return response
  if (
    !Object.hasOwn(output, CHILD_EXECUTION_ID_OUTPUT_KEY) &&
    !Object.hasOwn(output, CHILD_TRACE_DISABLED_OUTPUT_KEY)
  ) {
    return response
  }
  return {
    ...response,
    output: omit(output, [CHILD_EXECUTION_ID_OUTPUT_KEY, CHILD_TRACE_DISABLED_OUTPUT_KEY]),
  }
}

function isCustomBlockTool(toolId: string): boolean {
  return normalizeToolId(toolId) === 'deployed_block_executor'
}

/** Whether a tool's code or outputs were defined by a user, so its result is outside data. */
function returnsOutsideOutput(toolId: string): boolean {
  return isCustomTool(toolId) || isCustomBlockTool(toolId)
}

function withoutOutputCost(response: ToolResponse): ToolResponse {
  if (!isRecordLike(response.output)) return response
  return { ...response, output: omit(response.output, ['cost']) }
}

function accumulateToolCost(
  toolId: string,
  result: ToolResponse,
  runtime: ProviderRuntimeContext | undefined
): void {
  const total = toolOutputCost(result.output)
  if (total === 0 || !runtime) return
  const failedFunction = toolId === 'function_execute' && !result.success
  // A stop bills what success would: successful tool results plus failed Function runs.
  if (runtime.settledCost && (result.success || failedFunction)) runtime.settledCost.total += total
  if (failedFunction && runtime.failedFunctionToolCost) {
    runtime.failedFunctionToolCost.total += total
  }
}

/** The arguments a model sent a tool: no internal context, credentials, or fixed configuration. */
function modelSuppliedToolInput(
  toolId: string,
  params: Record<string, unknown>
): Record<string, unknown> {
  const declared = getToolParams(toolId)
  // MCP and custom tools declare their arguments only in the schema the model was given.
  const dynamicArgs = declared
    ? undefined
    : toRecord(toRecordOrNull(params._toolSchema)?.properties ?? {})
  const input: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(params)) {
    const visibility = declared?.[key]?.visibility
    const isArgument = declared
      ? Object.hasOwn(declared, key)
      : Object.hasOwn(dynamicArgs ?? {}, key)
    if (isArgument && visibility !== 'user-only' && visibility !== 'hidden') input[key] = value
  }
  return input
}

/** A test's answer to a tool call; a rejected mock becomes the tool's failure. */
async function resolveMockedTool(
  testHooks: ExecutionTestHooks,
  call: MockedToolCall,
  abortSignal: AbortSignal | undefined
): Promise<ToolResponse> {
  try {
    return { success: true, output: await testHooks.resolveToolMock(call, abortSignal) }
  } catch (error) {
    if (abortSignal?.aborted) throw error
    return { success: false, output: {}, error: getErrorMessage(error) }
  }
}

export async function executeProviderTool(
  toolId: string,
  params: Parameters<typeof executeTool>[1],
  options: ExecuteProviderToolOptions = {}
): Promise<ProviderToolExecutionResult> {
  const runtimeContext = providerRuntimeContext.getStore()
  const invocationId =
    isRecordLike(params._context) && typeof params._context.invocationId === 'string'
      ? params._context.invocationId
      : undefined
  const session = runtimeContext?.agentConversation
  runtimeContext?.executionContext?.abortSignal?.throwIfAborted()
  const executionToolId = runtimeContext?.toolIdByWireId?.get(toolId) ?? toolId
  const memoryRetrieval =
    executionToolId === AGENT_MEMORY_RETRIEVAL_TOOL_ID &&
    toolId === runtimeContext?.agentMemoryRetrieval?.tool.id
      ? runtimeContext?.agentMemoryRetrieval
      : undefined
  const recorded =
    invocationId && !memoryRetrieval ? await session?.getReplayResult(invocationId) : undefined
  if (recorded) {
    if (
      runtimeContext?.resolvedSecretTraceRegistry &&
      recorded.provenance &&
      !(await importDurableSecretProvenance(
        runtimeContext.resolvedSecretTraceRegistry,
        recorded.provenance,
        recorded.rawResponse
      ))
    ) {
      throw Object.assign(new Error('Recorded tool result provenance could not be restored'), {
        retryable: false,
      })
    }
    logger.info('Replayed a recorded Agent tool result')
    const rawResponse = isRecordLike(recorded.rawResponse.output.cost)
      ? {
          ...recorded.rawResponse,
          output: {
            ...recorded.rawResponse.output,
            cost: {
              ...recorded.rawResponse.output.cost,
              input: 0,
              output: 0,
              toolCost: 0,
              total: 0,
            },
          },
        }
      : recorded.rawResponse
    return {
      rawResponse,
      modelResponse:
        session?.getRecordedResult?.(invocationId!)?.modelResponse ?? recorded.modelResponse,
    }
  }
  const outsideOutput = returnsOutsideOutput(executionToolId)
  const recordResult = async (
    result: ProviderToolExecutionResult
  ): Promise<ProviderToolExecutionResult> => {
    try {
      if (session && invocationId) {
        // A recorded result is totalled from storage, where the outside-output mark is lost.
        const rawResponse = outsideOutput
          ? withoutOutputCost(result.rawResponse)
          : result.rawResponse
        await session.recordToolResult({
          invocationId,
          ...result,
          rawResponse,
          ...(runtimeContext?.resolvedSecretTraceRegistry
            ? {
                provenance: durableSecretProvenanceFromRegistry(
                  runtimeContext.resolvedSecretTraceRegistry,
                  rawResponse
                ),
              }
            : {}),
        })
        const retained = session.getRecordedResult?.(invocationId)
        if (retained && !memoryRetrieval)
          return { ...result, modelResponse: retained.modelResponse }
      }
    } catch {
      logger.warn('Agent tool result durability unavailable')
    }
    return result
  }
  const registry =
    options.resolvedSecretTraceRegistry ?? runtimeContext?.resolvedSecretTraceRegistry

  if (runtimeContext && Object.hasOwn(runtimeContext, 'resolvedSecretTraceRegistry') && !registry) {
    const response: ToolResponse = { success: false, output: {} }
    return { rawResponse: response, modelResponse: response }
  }
  const preparedInputProvenance = getPreparedProviderToolInputProvenance(params)
  const toolCallRegistry = registry
    ? preparedInputProvenance
      ? preparedInputProvenance.registry.forkForInputPaths(preparedInputProvenance.inputPaths, {
          propagated: true,
        })
      : runtimeContext
        ? registry.forkForInputPaths([])
        : registry.forkForToolCall()
    : undefined

  const callerContext = options.executionContext ?? runtimeContext?.executionContext
  const testHooks = callerContext?.testHooks
  const callerBlockId =
    isRecordLike(params._context) && typeof params._context.blockId === 'string'
      ? stripCloneSuffixes(params._context.blockId)
      : undefined
  if (
    testHooks &&
    callerBlockId &&
    !memoryRetrieval &&
    testHooks.mocksTool(callerBlockId, executionToolId)
  ) {
    const input = projectResolvedSecretModelContent(
      modelSuppliedToolInput(executionToolId, params),
      registry
    )
    const response: ToolResponse = input.safe
      ? await resolveMockedTool(
          testHooks,
          { blockId: callerBlockId, toolId: executionToolId, input: toRecord(input.value) },
          callerContext?.abortSignal
        )
      : {
          success: false,
          output: {},
          error: `Mocked tool "${executionToolId}" has inputs whose secrets cannot be redacted`,
        }
    return { rawResponse: response, modelResponse: response }
  }

  try {
    const executionContext = options.executionContext ?? runtimeContext?.executionContext
    const response = memoryRetrieval
      ? await memoryRetrieval.execute(params)
      : await executeTool(executionToolId, params, {
          ...options,
          ...(executionContext ? { executionContext } : {}),
          resolvedSecretTraceRegistry: toolCallRegistry,
        })
    // Only a custom block runs a child workflow, so no other tool may name one.
    const result = isCustomBlockTool(executionToolId) ? response : withoutChildTraceHandle(response)
    if (outsideOutput) markOutsideToolOutput(result.output)
    accumulateToolCost(executionToolId, result, runtimeContext)
    if (!registry || !toolCallRegistry) {
      return recordResult({ rawResponse: result, modelResponse: withoutChildTraceHandle(result) })
    }

    const modelResponse = withoutChildTraceHandle(
      toProviderModelResponse(result, projectToolResultForCopilot(result, toolCallRegistry))
    )
    registry.mergeToolCallRegistry(toolCallRegistry)
    return recordResult({ rawResponse: result, modelResponse })
  } catch (error) {
    if (!registry || !toolCallRegistry) throw error
    registry.mergeToolCallRegistry(toolCallRegistry)
    if (isAbortError(error)) throw error
    const rawResponse: ToolResponse = {
      success: false,
      output: {},
      error: getErrorMessage(error),
    }
    const modelResponse = toProviderModelResponse(
      rawResponse,
      projectToolResultForCopilot(rawResponse, toolCallRegistry)
    )
    return recordResult({ rawResponse, modelResponse })
  }
}
