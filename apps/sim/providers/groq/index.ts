import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { Groq } from 'groq-sdk'
import type { ChatCompletionCreateParamsStreaming as GroqChatCompletionCreateParamsStreaming } from 'groq-sdk/resources/chat/completions'
import type {
  ChatCompletionChunk,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { NormalizedBlockOutput, StreamingExecution } from '@/executor/types'
import { MAX_TOOL_ITERATIONS } from '@/providers'
import { formatMessagesForProvider } from '@/providers/attachments'
import {
  isConversationContextError,
  prepareConversationGeneration,
} from '@/providers/conversation-generation'
import {
  captureProviderConversationStep,
  recordProviderConversationToolError,
  recordProviderConversationUsage,
} from '@/providers/conversation-history'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import { getChatCompletionConversationUsage } from '@/providers/openai-compat/conversation-usage'
import { createOpenAICompatibleAgentEventStream } from '@/providers/openai-compat/stream-events'
import { createOpenAICompatStreamingToolLoopStream } from '@/providers/openai-compat/streaming-tool-loop'
import { createChatCompletionUsageMeter } from '@/providers/openai-compat/usage-meter'
import { buildJsonSchemaResponseFormat } from '@/providers/response-format'
import { executeProviderTool } from '@/providers/runtime-context'
import { createSettledAgentEventStream } from '@/providers/stream-events'
import { createStreamingExecution } from '@/providers/streaming-execution'
import {
  isAbortError,
  parseToolArguments,
  providerFailureLogLevel,
} from '@/providers/streaming-tool-loop-shared'
import { adaptOpenAIChatToolSchema } from '@/providers/tool-schema-adapter'
import { enrichLastModelSegmentFromChatCompletions } from '@/providers/trace-enrichment'
import { openAICompatTransport } from '@/providers/transport'
import type {
  ProviderConfig,
  ProviderRequest,
  ProviderResponse,
  TimeSegment,
} from '@/providers/types'
import { ProviderError } from '@/providers/types'
import {
  isFunctionToolCall,
  prepareToolExecution,
  prepareToolsWithUsageControl,
  sumToolCosts,
  trackForcedToolUsage,
} from '@/providers/utils'

const logger = createLogger('GroqProvider')

export const groqProvider: ProviderConfig = {
  id: 'groq',
  name: 'Groq',
  description: "Groq's LLM models with high-performance inference",
  version: '1.0.0',
  models: getProviderModels('groq'),
  defaultModel: getProviderDefaultModel('groq'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (!request.apiKey) {
      throw new UserFailure('API key is required for Groq')
    }

    const groq = new Groq({
      apiKey: request.apiKey,
      ...openAICompatTransport(),
      fetch: outboundFetch,
    })

    const allMessages = []

    if (request.systemPrompt) {
      allMessages.push({
        role: 'system',
        content: request.systemPrompt,
      })
    }

    if (request.context) {
      allMessages.push({
        role: 'user',
        content: request.context,
      })
    }

    if (request.messages) {
      allMessages.push(...request.messages)
    }
    const formattedMessages = formatMessagesForProvider(allMessages, 'groq')

    const tools = request.tools?.length
      ? request.tools.map((tool) => adaptOpenAIChatToolSchema(tool))
      : undefined

    const payload: any = {
      model: request.model.replace(/^groq\//i, ''),
      messages: formattedMessages,
    }

    if (request.temperature !== undefined) payload.temperature = request.temperature
    if (request.maxTokens != null) payload.max_completion_tokens = request.maxTokens

    /**
     * Groq reasoning: GPT-OSS uses include_reasoning + reasoning_effort; Qwen
     * uses reasoning_format: parsed (compatible with tools) and disables via
     * reasoning_effort: none. Reasoning params are only sent when the user set
     * a thinking level or an explicit effort — otherwise the request keeps the
     * legacy shape (Groq's server defaults already match what would be sent).
     */
    const groqModelId = payload.model as string
    const isGptOss = groqModelId.includes('gpt-oss')
    const isQwenReasoning = /qwen3/i.test(groqModelId)
    const hasExplicitEffort = Boolean(request.reasoningEffort && request.reasoningEffort !== 'auto')
    const hasThinkingLevel = Boolean(request.thinkingLevel && request.thinkingLevel !== 'none')
    if (isGptOss && (hasExplicitEffort || hasThinkingLevel)) {
      payload.include_reasoning = true
      payload.reasoning_effort = hasExplicitEffort ? request.reasoningEffort : 'medium'
    } else if (isQwenReasoning && hasExplicitEffort) {
      payload.reasoning_effort = request.reasoningEffort
      if (request.reasoningEffort !== 'none') payload.reasoning_format = 'parsed'
    } else if (isQwenReasoning && hasThinkingLevel) {
      payload.reasoning_format = 'parsed'
    } else if (isQwenReasoning && request.thinkingLevel === 'none') {
      payload.reasoning_effort = 'none'
    }

    let forcedTools: string[] = []
    let hasFilteredTools = false

    if (tools?.length) {
      const preparedTools = prepareToolsWithUsageControl(tools, request.tools, logger, 'openai')

      if (preparedTools.tools?.length) {
        payload.tools = preparedTools.tools
        payload.tool_choice = preparedTools.toolChoice || 'auto'
        forcedTools = preparedTools.forcedTools || []
        hasFilteredTools = preparedTools.hasFilteredTools

        logger.info('Groq request configuration:', {
          toolCount: preparedTools.tools.length,
          toolChoice: payload.tool_choice,
          forcedToolsCount: forcedTools.length,
          hasFilteredTools,
          model: request.model,
        })
      }
    }

    /**
     * Groq rejects a schema on a request that streams or carries tools, so structured output runs
     * unstreamed: the tool loop first, then one schema-only request.
     */
    const responseFormat = request.responseFormat
      ? buildJsonSchemaResponseFormat(request.responseFormat)
      : undefined
    const hasActiveTools = Boolean(payload.tools?.length)
    const canStream = request.stream && !responseFormat

    if (canStream && hasActiveTools) {
      logger.info('Using streaming tool loop for Groq request')

      const providerStartTime = Date.now()
      const providerStartTimeISO = new Date(providerStartTime).toISOString()
      const timeSegments: TimeSegment[] = []

      return createStreamingExecution({
        model: request.model,
        providerStartTime,
        providerStartTimeISO,
        timing: {
          kind: 'accumulated',
          modelTime: 0,
          toolsTime: 0,
          firstResponseTime: 0,
          iterations: 1,
          timeSegments,
        },
        initialTokens: { input: 0, output: 0, total: 0 },
        initialCost: { total: 0.0, input: 0.0, output: 0.0 },
        isStreaming: true,
        streamFormat: 'agent-events-v1',
        createStream: ({ output, finalizeTiming }) =>
          createOpenAICompatStreamingToolLoopStream({
            providerName: 'Groq',
            request,
            basePayload: payload,
            // double-cast-allowed: formatMessagesForProvider returns loosely-typed provider messages that are wire-compatible with the OpenAI chat.completions message params the shared loop expects
            messages: formattedMessages as unknown as ChatCompletionMessageParam[],
            createStream: async (params, options) => {
              const groqParams = {
                ...params,
                stream: true,
                // double-cast-allowed: groq-sdk chat params are wire-compatible with the OpenAI-typed payload built by the shared compat tool loop
              } as unknown as GroqChatCompletionCreateParamsStreaming
              const stream = await groq.chat.completions.create(groqParams, options)
              // double-cast-allowed: groq-sdk stream chunks are wire-compatible with the OpenAI ChatCompletionChunk shape the shared compat loop consumes
              return stream as unknown as AsyncIterable<ChatCompletionChunk>
            },
            logger,
            timeSegments,
            forcedTools,
            preserveAssistantReasoning: true,
            onComplete: (result) => {
              output.content = result.content
              output.tokens = result.tokens
              output.cost = result.cost
              output.toolCalls = result.toolCalls as NormalizedBlockOutput['toolCalls']
              if (output.providerTiming) {
                output.providerTiming.modelTime = result.modelTime
                output.providerTiming.toolsTime = result.toolsTime
                output.providerTiming.firstResponseTime = result.firstResponseTime
                output.providerTiming.iterations = result.iterations
              }
              finalizeTiming()
            },
          }),
      })
    }

    if (canStream && !hasActiveTools) {
      logger.info('Using streaming response for Groq request (no tools)')

      const providerStartTime = Date.now()
      const providerStartTimeISO = new Date(providerStartTime).toISOString()

      const streamResponse = await groq.chat.completions.create(
        await prepareConversationGeneration(request, 'chat-completions', {
          ...payload,
          stream: true,
        }),
        request.abortSignal ? { signal: request.abortSignal } : undefined
      )

      const streamingResult = createStreamingExecution({
        model: request.model,
        providerStartTime,
        providerStartTimeISO,
        timing: { kind: 'simple', segmentName: request.model },
        initialTokens: { input: 0, output: 0, total: 0 },
        initialCost: { input: 0, output: 0, total: 0 },
        isStreaming: true,
        streamFormat: 'agent-events-v1',
        createStream: ({ output, finalizeTiming }) =>
          createOpenAICompatibleAgentEventStream(
            // double-cast-allowed: payload is untyped so the SDK cannot resolve the streaming overload; groq-sdk stream chunks are wire-compatible with the OpenAI ChatCompletionChunk shape the adapter consumes
            streamResponse as unknown as AsyncIterable<ChatCompletionChunk>,
            {
              providerName: 'Groq',
              request,
              onComplete: ({ content, usage, thinking }) => {
                output.content = content
                const streamUsage = createChatCompletionUsageMeter(request.model)
                streamUsage.record(usage)
                output.tokens = { ...streamUsage.tokens }
                output.cost = streamUsage.cost()

                if (thinking) {
                  const segment = output.providerTiming?.timeSegments?.[0]
                  if (segment) {
                    segment.thinkingContent = thinking
                  }
                }
                finalizeTiming()
              },
            }
          ),
      })

      return streamingResult
    }

    const providerStartTime = Date.now()
    const providerStartTimeISO = new Date(providerStartTime).toISOString()

    try {
      const initialCallTime = Date.now()
      let toolChoice = payload.tool_choice
      let usedForcedTools: string[] = []
      if (responseFormat && !hasActiveTools) payload.response_format = responseFormat

      let currentResponse = await groq.chat.completions.create(
        await prepareConversationGeneration(request, 'chat-completions', payload),
        request.abortSignal ? { signal: request.abortSignal } : undefined
      )
      if (!currentResponse.choices[0]?.message?.tool_calls?.length) {
        await captureProviderConversationStep(
          request,
          'chat-completions',
          currentResponse.choices[0]?.message,
          getChatCompletionConversationUsage(currentResponse.usage)
        )
      }
      const firstResponseTime = Date.now() - initialCallTime

      let content = currentResponse.choices[0]?.message?.content || ''
      const usageMeter = createChatCompletionUsageMeter(request.model)
      usageMeter.record(currentResponse.usage)
      const toolCalls = []
      const toolResults: Record<string, unknown>[] = []
      const currentMessages = [...formattedMessages]
      let iterationCount = 0
      let modelTime = firstResponseTime
      let toolsTime = 0

      const timeSegments: TimeSegment[] = [
        {
          type: 'model',
          name: request.model,
          startTime: initialCallTime,
          endTime: initialCallTime + firstResponseTime,
          duration: firstResponseTime,
        },
      ]

      try {
        while (iterationCount < MAX_TOOL_ITERATIONS) {
          if (currentResponse.choices[0]?.message?.content) {
            content = currentResponse.choices[0].message.content
          }

          const toolCallsInResponse =
            currentResponse.choices[0]?.message?.tool_calls?.filter(isFunctionToolCall)

          enrichLastModelSegmentFromChatCompletions(
            timeSegments,
            currentResponse,
            toolCallsInResponse,
            { model: request.model, provider: 'groq' }
          )

          if (!toolCallsInResponse || toolCallsInResponse.length === 0) {
            break
          }

          const toolsStartTime = Date.now()

          await captureProviderConversationStep(
            request,
            'chat-completions',
            currentResponse.choices[0]?.message,
            getChatCompletionConversationUsage(currentResponse.usage)
          )
          const toolExecutionPromises = toolCallsInResponse.map(async (toolCall) => {
            const toolCallStartTime = Date.now()
            const toolName = toolCall.function.name

            try {
              const toolArgs = parseToolArguments(toolCall.function.arguments, toolName)
              const tool = request.tools?.find((t) => t.id === toolName)

              if (!tool) {
                await recordProviderConversationToolError(
                  request,
                  toolCall.id,
                  toolName,
                  `Tool "${toolName}" is not available`
                )
                const toolCallEndTime = Date.now()
                return {
                  toolCall,
                  toolName,
                  toolParams: {},
                  result: {
                    success: false,
                    output: undefined,
                    error: `Tool "${toolName}" is not available`,
                  },
                  startTime: toolCallStartTime,
                  endTime: toolCallEndTime,
                  duration: toolCallEndTime - toolCallStartTime,
                }
              }

              const { toolParams, executionParams } = prepareToolExecution(
                tool,
                toolArgs,
                request,
                toolCall.id
              )
              const { rawResponse, modelResponse } = await executeProviderTool(
                toolName,
                executionParams,
                {
                  signal: request.abortSignal,
                }
              )
              const toolCallEndTime = Date.now()

              return {
                toolCall,
                toolName,
                toolParams,
                result: rawResponse,
                modelResult: modelResponse,
                startTime: toolCallStartTime,
                endTime: toolCallEndTime,
                duration: toolCallEndTime - toolCallStartTime,
              }
            } catch (error) {
              if (isAbortError(error) || request.abortSignal?.aborted) {
                throw error
              }
              await recordProviderConversationToolError(
                request,
                toolCall.id,
                toolName,
                getErrorMessage(error, 'Tool execution failed')
              )
              const toolCallEndTime = Date.now()
              logger.error('Error processing tool call:', { error, toolName })

              return {
                toolCall,
                toolName,
                toolParams: {},
                result: {
                  success: false,
                  output: undefined,
                  error: getErrorMessage(error, 'Tool execution failed'),
                },
                startTime: toolCallStartTime,
                endTime: toolCallEndTime,
                duration: toolCallEndTime - toolCallStartTime,
              }
            }
          })

          const executionResults = await Promise.all(toolExecutionPromises)

          const assistantMessage = currentResponse.choices[0]?.message
          const assistantReasoning = (assistantMessage as { reasoning?: string } | undefined)
            ?.reasoning
          currentMessages.push({
            role: 'assistant',
            content: assistantMessage?.content ?? '',
            tool_calls: toolCallsInResponse.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: {
                name: tc.function.name,
                arguments: tc.function.arguments,
              },
            })),
            ...(assistantReasoning ? { reasoning: assistantReasoning } : {}),
          })

          for (const executionResult of executionResults) {
            const { toolCall, toolName, toolParams, result, startTime, endTime, duration } =
              executionResult
            const modelResult =
              'modelResult' in executionResult ? (executionResult.modelResult ?? result) : result

            timeSegments.push({
              type: 'tool',
              name: toolName,
              startTime: startTime,
              endTime: endTime,
              duration: duration,
              toolCallId: toolCall.id,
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
              duration: duration,
              result: resultContent,
              success: result.success,
            })

            currentMessages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              name: toolName,
              content: JSON.stringify(modelResultContent),
            })
          }

          const thisToolsTime = Date.now() - toolsStartTime
          toolsTime += thisToolsTime

          if (typeof toolChoice === 'object' && forcedTools.length > 0) {
            const toolTracking = trackForcedToolUsage(
              toolCallsInResponse,
              toolChoice,
              logger,
              'openai',
              forcedTools,
              usedForcedTools
            )
            usedForcedTools = toolTracking.usedForcedTools
            toolChoice = toolTracking.nextToolChoice ?? 'auto'
          }

          const nextPayload = {
            ...payload,
            messages: currentMessages,
            tool_choice: toolChoice,
          }

          const nextModelStartTime = Date.now()
          currentResponse = await groq.chat.completions.create(
            await prepareConversationGeneration(request, 'chat-completions', nextPayload),
            request.abortSignal ? { signal: request.abortSignal } : undefined
          )
          if (!currentResponse.choices[0]?.message?.tool_calls?.length) {
            await captureProviderConversationStep(
              request,
              'chat-completions',
              currentResponse.choices[0]?.message,
              getChatCompletionConversationUsage(currentResponse.usage)
            )
          }

          const nextModelEndTime = Date.now()
          const thisModelTime = nextModelEndTime - nextModelStartTime

          timeSegments.push({
            type: 'model',
            name: request.model,
            startTime: nextModelStartTime,
            endTime: nextModelEndTime,
            duration: thisModelTime,
          })

          modelTime += thisModelTime

          if (currentResponse.choices[0]?.message?.content) {
            content = currentResponse.choices[0].message.content
          }

          usageMeter.record(currentResponse.usage)

          iterationCount++
        }

        if (iterationCount === MAX_TOOL_ITERATIONS) {
          if (currentResponse.choices[0]?.message?.tool_calls?.length) {
            await recordProviderConversationUsage(
              request,
              getChatCompletionConversationUsage(currentResponse.usage)
            )
          }
          enrichLastModelSegmentFromChatCompletions(
            timeSegments,
            currentResponse,
            currentResponse.choices[0]?.message?.tool_calls?.filter(isFunctionToolCall),
            { model: request.model, provider: 'groq' }
          )
        }

        if (responseFormat && hasActiveTools) {
          const {
            tools: _tools,
            tool_choice: _toolChoice,
            ...schemaPayload
          } = { ...payload, messages: currentMessages, response_format: responseFormat }
          const finalStartTime = Date.now()
          currentResponse = await groq.chat.completions.create(
            await prepareConversationGeneration(request, 'chat-completions', schemaPayload),
            request.abortSignal ? { signal: request.abortSignal } : undefined
          )
          await captureProviderConversationStep(
            request,
            'chat-completions',
            currentResponse.choices[0]?.message,
            getChatCompletionConversationUsage(currentResponse.usage)
          )
          const finalEndTime = Date.now()
          timeSegments.push({
            type: 'model',
            name: 'Final structured response',
            startTime: finalStartTime,
            endTime: finalEndTime,
            duration: finalEndTime - finalStartTime,
          })
          modelTime += finalEndTime - finalStartTime
          content = currentResponse.choices[0]?.message?.content || content
          usageMeter.record(currentResponse.usage)
          enrichLastModelSegmentFromChatCompletions(timeSegments, currentResponse, undefined, {
            model: request.model,
            provider: 'groq',
          })
        }
      } catch (error) {
        logger[providerFailureLogLevel(error, request.abortSignal)]('Error in Groq request:', {
          error,
        })
        throw error
      }

      const iterations = timeSegments.filter((segment) => segment.type === 'model').length

      if (request.stream) {
        const settledCost = usageMeter.cost(sumToolCosts(toolResults))

        return createStreamingExecution({
          model: request.model,
          providerStartTime,
          providerStartTimeISO,
          timing: {
            kind: 'accumulated',
            modelTime,
            toolsTime,
            firstResponseTime,
            iterations,
            timeSegments,
          },
          initialTokens: { ...usageMeter.tokens },
          initialCost: settledCost,
          toolCalls:
            toolCalls.length > 0 ? { list: toolCalls, count: toolCalls.length } : undefined,
          isStreaming: true,
          streamFormat: 'agent-events-v1',
          createStream: ({ output, finalizeTiming }) => {
            output.content = content
            finalizeTiming()
            return createSettledAgentEventStream(content)
          },
        })
      }

      const providerEndTime = Date.now()
      const providerEndTimeISO = new Date(providerEndTime).toISOString()
      const totalDuration = providerEndTime - providerStartTime

      return {
        content,
        model: request.model,
        tokens: { ...usageMeter.tokens },
        cost: usageMeter.cost(),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        toolResults: toolResults.length > 0 ? toolResults : undefined,
        timing: {
          startTime: providerStartTimeISO,
          endTime: providerEndTimeISO,
          duration: totalDuration,
          modelTime: modelTime,
          toolsTime: toolsTime,
          firstResponseTime: firstResponseTime,
          iterations,
          timeSegments: timeSegments,
        },
      }
    } catch (error) {
      const providerEndTime = Date.now()
      const providerEndTimeISO = new Date(providerEndTime).toISOString()
      const totalDuration = providerEndTime - providerStartTime

      logger[providerFailureLogLevel(error, request.abortSignal)]('Error in Groq request:', {
        error,
        duration: totalDuration,
      })

      if (
        isAbortError(error) ||
        request.abortSignal?.aborted ||
        isConversationContextError(error)
      ) {
        throw error
      }
      throw new ProviderError(
        toError(error).message,
        {
          startTime: providerStartTimeISO,
          endTime: providerEndTimeISO,
          duration: totalDuration,
        },
        { cause: error }
      )
    }
  },
}
