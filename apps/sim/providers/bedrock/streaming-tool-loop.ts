import {
  type BedrockRuntimeClient,
  type ContentBlock,
  type ConversationRole,
  type ConverseCommandInput,
  ConverseStreamCommand,
  type Message as BedrockMessage,
  type SystemContentBlock,
  type TokenUsage,
  type Tool,
  type ToolConfiguration,
  type ToolResultBlock,
  type ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime'
/**
 * Live Bedrock ConverseStream tool loop.
 *
 * Text + tool_call_start/end events, with provider reasoning preserved for
 * subsequent model requests. Text emits live as `pending`
 * deltas and a `turn_end` event classifies each turn, so the pump projects
 * only final-turn text to the answer channel. Abort → cancelled.
 */
import type { Logger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { MAX_TOOL_ITERATIONS } from '@/providers'
import {
  addBedrockUsage,
  buildBedrockUsageCost,
  buildBedrockUsageTokens,
  createBedrockUsageAccumulator,
  toBedrockConversationUsage,
} from '@/providers/bedrock/usage'
import {
  bedrockFailureLogLevel,
  checkForForcedToolUsage,
  generateToolUseId,
  getBedrockReasoningText,
  getBedrockStreamError,
  supportsToolResultStatus,
} from '@/providers/bedrock/utils'
import { prepareConversationGeneration } from '@/providers/conversation-generation'
import {
  captureProviderConversationStep,
  recordProviderConversationToolError,
} from '@/providers/conversation-history'
import { executeProviderTool } from '@/providers/runtime-context'
import type { AgentStreamEvent, ToolCallEndStatus } from '@/providers/stream-events'
import {
  isAbortError,
  settleOpenTools,
  type StreamingToolLoopComplete,
  terminateToolLoop,
} from '@/providers/streaming-tool-loop-shared'
import { enrichLastModelSegment } from '@/providers/trace-enrichment'
import type { ProviderRequest, TimeSegment } from '@/providers/types'
import { prepareToolExecution, sumToolCosts } from '@/providers/utils'

export interface CreateBedrockStreamingToolLoopStreamOptions {
  client: BedrockRuntimeClient
  modelId: string
  request: ProviderRequest
  messages: BedrockMessage[]
  system?: SystemContentBlock[]
  inferenceConfig: { temperature?: number; maxTokens?: number }
  /** Model-specific fields such as Claude's thinking configuration, sent on every turn. */
  additionalModelRequestFields?: ConverseCommandInput['additionalModelRequestFields']
  bedrockTools: Tool[]
  toolChoice: ToolConfiguration['toolChoice']
  logger: Logger
  timeSegments: TimeSegment[]
  forcedTools?: string[]
  onComplete: (result: StreamingToolLoopComplete) => void
}

interface AssembledToolUse {
  toolUseId: string
  name: string
  inputJson: string
}

type DrainedContentBlock = ContentBlock | { pendingToolUseId: string }

type ToolUseInput = NonNullable<ToolUseBlock['input']>

function parseToolInput(inputJson: string): Record<string, ToolUseInput> {
  if (!inputJson.trim()) return {}
  try {
    const parsed = JSON.parse(inputJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Tool input must be a JSON object')
    }
    return parsed as Record<string, ToolUseInput>
  } catch (error) {
    throw new Error(`Invalid Bedrock tool input: ${getErrorMessage(error)}`, { cause: error })
  }
}

async function drainBedrockTurn(
  stream: AsyncIterable<import('@aws-sdk/client-bedrock-runtime').ConverseStreamOutput>,
  controller: ReadableStreamDefaultController<AgentStreamEvent>,
  openTools: Map<string, string>
): Promise<{
  text: string
  toolUses: AssembledToolUse[]
  content: DrainedContentBlock[]
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens?: number
  cacheWriteInputTokens?: number
  cacheDetails?: TokenUsage['cacheDetails']
  stopReason?: string
}> {
  let text = ''
  const toolsByIndex = new Map<number, AssembledToolUse>()
  const textByIndex = new Map<number, string>()
  const reasoningByIndex = new Map<
    number,
    { text: string; signature: string; redacted: Uint8Array[] }
  >()
  let currentIndex: number | undefined
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadInputTokens: number | undefined
  let cacheWriteInputTokens: number | undefined
  let cacheDetails: TokenUsage['cacheDetails']
  let stopReason: string | undefined

  for await (const event of stream) {
    const streamError = getBedrockStreamError(event)
    if (streamError) throw streamError

    if (event.contentBlockStart) {
      currentIndex = event.contentBlockStart.contentBlockIndex
      const start = event.contentBlockStart.start
      if (start && 'toolUse' in start && start.toolUse) {
        const id = start.toolUse.toolUseId || generateToolUseId(start.toolUse.name || 'tool')
        const name = start.toolUse.name || ''
        if (typeof currentIndex === 'number') {
          toolsByIndex.set(currentIndex, { toolUseId: id, name, inputJson: '' })
        }
        if (id && name && !openTools.has(id)) {
          openTools.set(id, name)
          controller.enqueue({ type: 'tool_call_start', id, name })
        }
      }
      continue
    }

    if (event.contentBlockDelta) {
      const idx = event.contentBlockDelta.contentBlockIndex ?? currentIndex
      const delta = event.contentBlockDelta.delta
      if (delta?.reasoningContent && typeof idx === 'number') {
        let reasoning = reasoningByIndex.get(idx)
        if (!reasoning) {
          reasoning = { text: '', signature: '', redacted: [] }
          reasoningByIndex.set(idx, reasoning)
        }
        reasoning.text += delta.reasoningContent.text ?? ''
        reasoning.signature += delta.reasoningContent.signature ?? ''
        if (delta.reasoningContent.redactedContent) {
          reasoning.redacted.push(delta.reasoningContent.redactedContent)
        }
        if (delta.reasoningContent.text) {
          controller.enqueue({ type: 'thinking_delta', text: delta.reasoningContent.text })
        }
      }
      if (delta?.text) {
        text += delta.text
        if (typeof idx === 'number') {
          textByIndex.set(idx, (textByIndex.get(idx) ?? '') + delta.text)
        }
        // Live pending text: sinks render it now; the pump projects it to the
        // answer only when this turn's turn_end says 'final'.
        controller.enqueue({ type: 'text_delta', text: delta.text, turn: 'pending' })
      }
      if (delta && 'toolUse' in delta && delta.toolUse?.input && typeof idx === 'number') {
        const pending = toolsByIndex.get(idx)
        if (pending) {
          pending.inputJson += delta.toolUse.input
        }
      }
      continue
    }

    if (event.metadata?.usage) {
      inputTokens = event.metadata.usage.inputTokens ?? inputTokens
      outputTokens = event.metadata.usage.outputTokens ?? outputTokens
      cacheReadInputTokens = event.metadata.usage.cacheReadInputTokens
      cacheWriteInputTokens = event.metadata.usage.cacheWriteInputTokens
      cacheDetails = event.metadata.usage.cacheDetails
      continue
    }

    if (event.messageStop?.stopReason) {
      stopReason = event.messageStop.stopReason
    }
  }

  const contentByIndex = new Map<number, DrainedContentBlock>()
  for (const [index, blockText] of textByIndex) {
    if (blockText.trim()) contentByIndex.set(index, { text: blockText })
  }
  for (const [index, tool] of toolsByIndex) {
    contentByIndex.set(index, { pendingToolUseId: tool.toolUseId })
  }
  for (const [index, reasoning] of reasoningByIndex) {
    if (reasoning.redacted.length > 0) {
      const redactedContent = new Uint8Array(
        reasoning.redacted.reduce((size, chunk) => size + chunk.length, 0)
      )
      let offset = 0
      for (const chunk of reasoning.redacted) {
        redactedContent.set(chunk, offset)
        offset += chunk.length
      }
      contentByIndex.set(index, { reasoningContent: { redactedContent } })
    } else {
      contentByIndex.set(index, {
        reasoningContent: {
          reasoningText: { text: reasoning.text, signature: reasoning.signature },
        },
      })
    }
  }

  return {
    text,
    toolUses: [...toolsByIndex.values()],
    content: [...contentByIndex.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, block]) => block),
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheWriteInputTokens,
    cacheDetails,
    stopReason,
  }
}

/**
 * Multi-turn Bedrock ConverseStream tool loop as agent-events-v1.
 */
export function createBedrockStreamingToolLoopStream(
  options: CreateBedrockStreamingToolLoopStreamOptions
): ReadableStream<AgentStreamEvent> {
  const {
    client,
    modelId,
    request,
    messages: initialMessages,
    system,
    inferenceConfig,
    additionalModelRequestFields,
    bedrockTools,
    logger,
    timeSegments,
    onComplete,
  } = options
  const forcedTools = options.forcedTools ?? []
  const originalToolChoice = options.toolChoice
  const loopAbortController = new AbortController()
  const abortFromRequest = () => loopAbortController.abort(request.abortSignal?.reason)
  let consumerCancelled = false

  if (request.abortSignal?.aborted) {
    abortFromRequest()
  } else {
    request.abortSignal?.addEventListener('abort', abortFromRequest, { once: true })
  }

  return new ReadableStream<AgentStreamEvent>({
    async start(controller) {
      const currentMessages = [...initialMessages]
      let toolChoice = originalToolChoice
      let usedForcedTools: string[] = []
      let hasUsedForcedTool = false

      let content = ''
      let iterationCount = 0
      let modelCalls = 0
      let sawFinalTurn = false
      let modelTime = 0
      let toolsTime = 0
      let firstResponseTime = 0
      const usage = createBedrockUsageAccumulator(request.model)
      const toolCalls: unknown[] = []
      const toolResults: Record<string, unknown>[] = []
      const openToolStarts = new Map<string, string>()
      const reportProgress = () => {
        const toolCost = sumToolCosts(toolResults)
        const cost = buildBedrockUsageCost(usage)
        onComplete({
          content,
          tokens: buildBedrockUsageTokens(usage),
          cost: {
            input: cost.input,
            output: cost.output,
            toolCost: toolCost || undefined,
            total: cost.total + toolCost,
            pricing: cost.pricing,
          },
          toolCalls:
            toolCalls.length > 0 ? { list: toolCalls, count: toolCalls.length } : undefined,
          modelTime,
          toolsTime,
          firstResponseTime,
          iterations: modelCalls,
        })
      }

      try {
        while (modelCalls <= MAX_TOOL_ITERATIONS) {
          if (loopAbortController.signal.aborted) {
            settleOpenTools(controller, openToolStarts, 'cancelled')
            throw new DOMException('Stream aborted', 'AbortError')
          }

          const finalSynthesis = iterationCount >= MAX_TOOL_ITERATIONS
          /**
           * Bedrock's ToolChoice has no `none`, and `toolConfig` is required
           * once the history carries toolUse/toolResult blocks — dropping it to
           * force a text-only turn makes Bedrock reject the request outright.
           * Keep the tools and relax to `auto`; the `finalSynthesis` guard below
           * rejects a tool call the model makes anyway.
           */
          const toolConfig: ToolConfiguration | undefined = bedrockTools.length
            ? { tools: bedrockTools, toolChoice: finalSynthesis ? { auto: {} } : toolChoice }
            : undefined

          const modelStart = Date.now()
          const command = new ConverseStreamCommand(
            await prepareConversationGeneration(request, 'bedrock', {
              modelId,
              messages: currentMessages,
              system: system && system.length > 0 ? system : undefined,
              inferenceConfig,
              ...(additionalModelRequestFields ? { additionalModelRequestFields } : {}),
              toolConfig,
            })
          )

          const streamResponse = await client.send(command, {
            abortSignal: loopAbortController.signal,
          })
          if (!streamResponse.stream) {
            throw new Error('No stream returned from Bedrock')
          }

          const drained = await drainBedrockTurn(streamResponse.stream, controller, openToolStarts)
          const modelEnd = Date.now()
          const thisModelTime = modelEnd - modelStart
          modelTime += thisModelTime
          modelCalls++
          if (iterationCount === 0) {
            firstResponseTime = thisModelTime
          }

          timeSegments.push({
            type: 'model',
            name: request.model,
            startTime: modelStart,
            endTime: modelEnd,
            duration: thisModelTime,
          })

          addBedrockUsage(usage, drained)
          const turnUsage = createBedrockUsageAccumulator(request.model)
          addBedrockUsage(turnUsage, drained)
          const turnCost = buildBedrockUsageCost(turnUsage)

          /**
           * Only execute tools when the model actually stopped to call them.
           * On `max_tokens` / `malformed_tool_use` the accumulated input JSON
           * is truncated and would parse to empty or partial arguments.
           */
          const toolsExecutable = drained.stopReason === 'tool_use'
          if (drained.toolUses.length > 0 && !toolsExecutable) {
            settleOpenTools(controller, openToolStarts, 'error')
            throw new Error(
              `Bedrock returned tool use with stop reason ${drained.stopReason ?? 'missing'}`
            )
          }
          if (finalSynthesis && drained.toolUses.length > 0) {
            settleOpenTools(controller, openToolStarts, 'error')
            throw new Error('Bedrock returned tool use during final synthesis')
          }
          const executableToolUses = toolsExecutable ? drained.toolUses : []
          const cappedTextTurn = drained.stopReason === 'max_tokens' && openToolStarts.size === 0
          if (
            executableToolUses.length === 0 &&
            drained.stopReason !== 'end_turn' &&
            drained.stopReason !== 'stop_sequence' &&
            !cappedTextTurn
          ) {
            throw new Error(
              `Bedrock stream ended with stop reason ${drained.stopReason ?? 'missing'}`
            )
          }

          const turnTag = executableToolUses.length > 0 ? 'intermediate' : 'final'
          controller.enqueue({ type: 'turn_end', turn: turnTag })
          content = drained.text

          const assembledToolUses = executableToolUses.map((t) => ({
            toolUseId: t.toolUseId,
            name: t.name,
            input: parseToolInput(t.inputJson),
          }))

          const toolUsesById = new Map(
            assembledToolUses.map((toolUse) => [toolUse.toolUseId, toolUse])
          )
          const assistantMessage: BedrockMessage = {
            role: 'assistant' as ConversationRole,
            content: drained.content.map((block) => {
              if (!('pendingToolUseId' in block)) return block
              const toolUse = toolUsesById.get(block.pendingToolUseId)
              if (!toolUse) throw new Error('Missing assembled Bedrock tool use')
              return { toolUse }
            }),
          }
          await captureProviderConversationStep(
            request,
            'bedrock',
            assistantMessage,
            toBedrockConversationUsage(drained, request.model),
            { requestHistory: currentMessages }
          )

          const thinkingContent = getBedrockReasoningText(assistantMessage.content ?? [])
          enrichLastModelSegment(timeSegments, {
            assistantContent: drained.text || undefined,
            thinkingContent: thinkingContent || undefined,
            toolCalls:
              assembledToolUses.length > 0
                ? assembledToolUses.map((t) => ({
                    id: t.toolUseId || '',
                    name: t.name || '',
                    arguments: t.input,
                  }))
                : undefined,
            finishReason: drained.stopReason,
            tokens: buildBedrockUsageTokens(turnUsage),
            cost: {
              input: turnCost.input,
              output: turnCost.output,
              total: turnCost.total,
            },
            provider: 'bedrock',
          })

          const forcedCheck = checkForForcedToolUsage(
            assembledToolUses.map((t) => ({ name: t.name || '' })),
            toolChoice,
            forcedTools,
            usedForcedTools
          )
          if (forcedCheck) {
            hasUsedForcedTool = forcedCheck.hasUsedForcedTool
            usedForcedTools = forcedCheck.usedForcedTools
          }

          if (assembledToolUses.length === 0) {
            sawFinalTurn = true
            break
          }

          const toolsStartTime = Date.now()
          const orderedResults = await Promise.all(
            assembledToolUses.map(async (toolUse) => {
              const toolCallStartTime = Date.now()
              const toolName = toolUse.name || ''
              /** Already a non-null, non-array object: `parseToolInput` throws otherwise. */
              const toolArgs: Record<string, unknown> = toolUse.input
              const toolUseId = toolUse.toolUseId || generateToolUseId(toolName)

              try {
                if (loopAbortController.signal.aborted) {
                  throw new DOMException('Stream aborted', 'AbortError')
                }

                const tool = request.tools?.find((t) => t.id === toolName)
                if (!tool) {
                  await recordProviderConversationToolError(
                    request,
                    toolUse.toolUseId,
                    toolName,
                    `Tool "${toolName}" is not available`
                  )
                  const value = {
                    toolUse,
                    toolUseId,
                    toolName,
                    toolArgs,
                    toolParams: {} as Record<string, unknown>,
                    result: {
                      success: false as const,
                      output: undefined,
                      error: `Tool not found: ${toolName}`,
                    },
                    startTime: toolCallStartTime,
                    endTime: Date.now(),
                    duration: Date.now() - toolCallStartTime,
                    status: 'error' as ToolCallEndStatus,
                  }
                  openToolStarts.delete(toolUseId)
                  controller.enqueue({
                    type: 'tool_call_end',
                    id: toolUseId,
                    name: toolName,
                    status: 'error',
                  })
                  return value
                }

                const { toolParams, executionParams } = prepareToolExecution(
                  tool,
                  toolArgs,
                  request,
                  toolUse.toolUseId
                )
                const { rawResponse, modelResponse } = await executeProviderTool(
                  toolName,
                  executionParams,
                  {
                    signal: loopAbortController.signal,
                  }
                )
                const toolCallEndTime = Date.now()
                const status: ToolCallEndStatus = rawResponse.success ? 'success' : 'error'
                openToolStarts.delete(toolUseId)
                controller.enqueue({
                  type: 'tool_call_end',
                  id: toolUseId,
                  name: toolName,
                  status,
                })
                return {
                  toolUse,
                  toolUseId,
                  toolName,
                  toolArgs,
                  toolParams,
                  result: rawResponse,
                  modelResult: modelResponse,
                  startTime: toolCallStartTime,
                  endTime: toolCallEndTime,
                  duration: toolCallEndTime - toolCallStartTime,
                  status,
                }
              } catch (error) {
                const toolCallEndTime = Date.now()
                if (loopAbortController.signal.aborted) {
                  openToolStarts.delete(toolUseId)
                  controller.enqueue({
                    type: 'tool_call_end',
                    id: toolUseId,
                    name: toolName,
                    status: 'cancelled',
                  })
                  throw error
                }
                if (isAbortError(error)) {
                  openToolStarts.delete(toolUseId)
                  controller.enqueue({
                    type: 'tool_call_end',
                    id: toolUseId,
                    name: toolName,
                    status: 'error',
                  })
                  throw error
                }

                await recordProviderConversationToolError(
                  request,
                  toolUse.toolUseId,
                  toolName,
                  getErrorMessage(error, 'Tool execution failed')
                )
                logger.error('Error processing tool call:', { error, toolName })
                const status: ToolCallEndStatus = 'error'
                openToolStarts.delete(toolUseId)
                controller.enqueue({
                  type: 'tool_call_end',
                  id: toolUseId,
                  name: toolName,
                  status,
                })
                return {
                  toolUse,
                  toolUseId,
                  toolName,
                  toolArgs,
                  toolParams: {} as Record<string, unknown>,
                  result: {
                    success: false as const,
                    output: undefined,
                    error: getErrorMessage(error, 'Tool execution failed'),
                  },
                  startTime: toolCallStartTime,
                  endTime: toolCallEndTime,
                  duration: toolCallEndTime - toolCallStartTime,
                  status,
                }
              }
            })
          )

          toolsTime += Date.now() - toolsStartTime

          currentMessages.push(assistantMessage)

          const toolResultContent: ContentBlock[] = []
          for (const value of orderedResults) {
            const { toolUseId, toolName, toolParams, result, startTime, endTime, duration } = value
            const modelResult = 'modelResult' in value ? value.modelResult : result

            timeSegments.push({
              type: 'tool',
              name: toolName,
              startTime,
              endTime,
              duration,
              toolCallId: toolUseId,
            })

            let resultContent: unknown
            if (result.success) {
              if (isRecordLike(result.output)) {
                toolResults.push(result.output)
              }
              resultContent = result.output ?? null
            } else {
              resultContent = {
                error: true,
                message: result.error || 'Tool execution failed',
                tool: toolName,
              }
            }
            const modelResultContent = modelResult.success
              ? (modelResult.output ?? null)
              : {
                  error: true,
                  message: modelResult.error || 'Tool execution failed',
                  tool: toolName,
                }

            toolCalls.push({
              name: toolName,
              arguments: toolParams,
              startTime: new Date(startTime).toISOString(),
              endTime: new Date(endTime).toISOString(),
              duration,
              result: resultContent,
              success: result.success,
            })

            const toolResultBlock: ToolResultBlock = {
              toolUseId,
              content: [{ text: JSON.stringify(modelResultContent) }],
              ...(supportsToolResultStatus(modelId)
                ? { status: modelResult.success ? 'success' : 'error' }
                : {}),
            }
            toolResultContent.push({ toolResult: toolResultBlock })
          }

          if (toolResultContent.length > 0) {
            currentMessages.push({
              role: 'user' as ConversationRole,
              content: toolResultContent,
            })
          }

          if (
            typeof originalToolChoice === 'object' &&
            hasUsedForcedTool &&
            forcedTools.length > 0
          ) {
            const remainingTools = forcedTools.filter((tool) => !usedForcedTools.includes(tool))
            toolChoice =
              remainingTools.length > 0 ? { tool: { name: remainingTools[0] } } : { auto: {} }
          } else if (hasUsedForcedTool && typeof originalToolChoice === 'object') {
            toolChoice = { auto: {} }
          }

          iterationCount += 1
        }

        if (!sawFinalTurn) {
          throw new Error('Bedrock tool loop ended without a final response')
        }

        reportProgress()
        controller.close()
      } catch (error) {
        reportProgress()
        terminateToolLoop({
          controller,
          openTools: openToolStarts,
          aborted: loopAbortController.signal.aborted,
          consumerCancelled,
          error,
          onUnexpectedError: (cause, level) =>
            logger[bedrockFailureLogLevel(cause, level)]('Bedrock streaming tool loop failed', {
              error: toError(cause).message,
            }),
        })
      } finally {
        request.abortSignal?.removeEventListener('abort', abortFromRequest)
      }
    },
    cancel(reason) {
      consumerCancelled = true
      loopAbortController.abort(reason)
      request.abortSignal?.removeEventListener('abort', abortFromRequest)
    },
  })
}
