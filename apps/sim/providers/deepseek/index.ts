import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import OpenAI from 'openai'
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
  generateSchemaInstructions,
  isFunctionToolCall,
  prepareToolExecution,
  prepareToolsWithUsageControl,
  sumToolCosts,
  trackForcedToolUsage,
} from '@/providers/utils'

const logger = createLogger('DeepseekProvider')

/** JSON mode can return only whitespace with a normal stop, which would pass for an answer. */
function assertJsonAnswer(content: string | null | undefined): void {
  if (!content?.trim()) {
    throw new Error(
      'DeepSeek returned an empty answer for the requested response format. Try again.'
    )
  }
}

export const deepseekProvider: ProviderConfig = {
  id: 'deepseek',
  name: 'Deepseek',
  description: "Deepseek's chat models",
  version: '1.0.0',
  models: getProviderModels('deepseek'),
  defaultModel: getProviderDefaultModel('deepseek'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (!request.apiKey) {
      throw new UserFailure('API key is required for Deepseek')
    }

    const providerStartTime = Date.now()
    const providerStartTimeISO = new Date(providerStartTime).toISOString()

    try {
      const deepseek = new OpenAI({
        ...openAICompatTransport(),
        fetch: outboundFetch,
        apiKey: request.apiKey,
        baseURL: 'https://api.deepseek.com',
      })

      const allMessages = []

      /** DeepSeek has no schema-constrained output, only a JSON mode that needs the shape in the prompt. */
      const schemaInstructions = request.responseFormat
        ? generateSchemaInstructions(
            request.responseFormat.schema || request.responseFormat,
            request.responseFormat.name
          )
        : undefined
      const systemPrompt = [request.systemPrompt, schemaInstructions].filter(Boolean).join('\n\n')
      if (systemPrompt) {
        allMessages.push({
          role: 'system',
          content: systemPrompt,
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
      const formattedMessages = formatMessagesForProvider(allMessages, 'deepseek')

      const tools = request.tools?.length
        ? request.tools.map((tool) => adaptOpenAIChatToolSchema(tool))
        : undefined

      const payload: any = {
        model: request.model,
        messages: formattedMessages,
      }

      if (request.temperature !== undefined) payload.temperature = request.temperature
      if (request.maxTokens != null) payload.max_tokens = request.maxTokens

      /**
       * DeepSeek Think mode: reasoning_content streams when enabled (or inherent
       * on reasoner). The API default is enabled, so 'none' must explicitly send
       * `disabled`; unset sends nothing to preserve the legacy request shape.
       */
      const usesThinkingMode =
        request.thinkingLevel !== undefined
          ? request.thinkingLevel !== 'none'
          : request.model !== 'deepseek-chat'
      if (request.thinkingLevel && request.thinkingLevel !== 'none') {
        payload.thinking = { type: 'enabled' }
      } else if (request.thinkingLevel === 'none') {
        payload.thinking = { type: 'disabled' }
      }
      if (request.reasoningEffort && !['auto', 'none'].includes(request.reasoningEffort)) {
        payload.reasoning_effort =
          request.reasoningEffort === 'minimal'
            ? 'low'
            : request.reasoningEffort === 'xhigh' || request.reasoningEffort === 'medium'
              ? 'high'
              : request.reasoningEffort
      }

      let preparedTools: ReturnType<typeof prepareToolsWithUsageControl> | null = null

      if (tools?.length) {
        preparedTools = prepareToolsWithUsageControl(tools, request.tools, logger, 'deepseek')
        const { tools: filteredTools, toolChoice } = preparedTools

        if (filteredTools?.length) {
          payload.tools = filteredTools
          if (toolChoice && !usesThinkingMode) {
            payload.tool_choice = toolChoice
          }

          logger.info('Deepseek request configuration:', {
            toolCount: filteredTools.length,
            toolChoice:
              !toolChoice || usesThinkingMode
                ? 'provider-default'
                : typeof toolChoice === 'string'
                  ? toolChoice
                  : toolChoice.type === 'function'
                    ? `force:${toolChoice.function.name}`
                    : toolChoice.type === 'tool'
                      ? `force:${toolChoice.name}`
                      : toolChoice.type === 'any'
                        ? `force:${toolChoice.any?.name || 'unknown'}`
                        : 'unknown',
            model: request.model,
          })
        }
      }

      /** JSON mode would apply to tool turns too, so a tool run asks for it on a last tool-free request. */
      const responseFormat = request.responseFormat ? { type: 'json_object' } : undefined
      const needsSchemaPass = Boolean(responseFormat && payload.tools?.length)
      if (responseFormat && !needsSchemaPass) payload.response_format = responseFormat

      if (request.stream && payload.tools?.length && !needsSchemaPass) {
        logger.info('Using streaming tool loop for DeepSeek request')

        const timeSegments: TimeSegment[] = []
        const forcedTools = preparedTools?.forcedTools || []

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
              providerName: 'Deepseek',
              request,
              basePayload: payload,
              messages:
                // double-cast-allowed: formatMessagesForProvider returns loosely-typed provider messages that are wire-compatible with the OpenAI chat.completions message params the shared loop expects
                formattedMessages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
              createStream: async (params, options) =>
                deepseek.chat.completions.create(
                  {
                    ...params,
                    stream: true,
                    stream_options: { include_usage: true },
                  },
                  options
                ),
              logger,
              timeSegments,
              forcedTools,
              /**
               * DeepSeek requires reasoning_content passed back on tool-call
               * turns whenever the API returns it (thinking defaults to enabled
               * server-side); it is ignored on non-tool turns, so preserving
               * unconditionally is always safe.
               */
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

      if (request.stream && !payload.tools?.length) {
        logger.info('Using streaming response for DeepSeek request (no tools)')

        const streamResponse = await deepseek.chat.completions.create(
          await prepareConversationGeneration(request, 'chat-completions', {
            ...payload,
            stream: true,
            stream_options: { include_usage: true },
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
              // double-cast-allowed: payload is untyped so the SDK cannot resolve the streaming overload; the stream yields OpenAI ChatCompletionChunk objects
              streamResponse as unknown as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>,
              {
                providerName: 'Deepseek',
                request,
                assertContent: responseFormat ? assertJsonAnswer : undefined,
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

      /** Runs before the answer is saved to history, so a retry never replays a rejected one. */
      const requireJsonAnswer = async (response: OpenAI.Chat.Completions.ChatCompletion) => {
        try {
          assertJsonAnswer(response.choices[0]?.message?.content)
        } catch (error) {
          await recordProviderConversationUsage(
            request,
            getChatCompletionConversationUsage(response.usage)
          )
          throw error
        }
      }

      const initialCallTime = Date.now()
      const originalToolChoice = payload.tool_choice
      const forcedTools = preparedTools?.forcedTools || []
      let usedForcedTools: string[] = []

      let currentResponse = await deepseek.chat.completions.create(
        await prepareConversationGeneration(request, 'chat-completions', payload),
        request.abortSignal ? { signal: request.abortSignal } : undefined
      )
      if (responseFormat && !needsSchemaPass) await requireJsonAnswer(currentResponse)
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
      let hasUsedForcedTool = false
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

      const toolCallsResponse =
        currentResponse.choices[0]?.message?.tool_calls?.filter(isFunctionToolCall)
      if (typeof originalToolChoice === 'object' && toolCallsResponse?.length) {
        const result = trackForcedToolUsage(
          toolCallsResponse,
          originalToolChoice,
          logger,
          'deepseek',
          forcedTools,
          usedForcedTools
        )
        hasUsedForcedTool = result.hasUsedForcedTool
        usedForcedTools = result.usedForcedTools
      }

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
            { model: request.model, provider: 'deepseek' }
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
          const assistantHistory: {
            role: string
            content: string
            tool_calls: Array<{
              id: string
              type: string
              function: { name: string; arguments: string }
            }>
            reasoning_content?: string
          } = {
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
          }
          /**
           * DeepSeek requires reasoning_content passed back on tool-call turns
           * whenever the API returns it (thinking defaults to enabled
           * server-side, so this applies even without an explicit thinking
           * level); it is ignored on non-tool turns.
           */
          if (assistantMessage) {
            const reasoningContent = (assistantMessage as { reasoning_content?: string })
              .reasoning_content
            if (typeof reasoningContent === 'string' && reasoningContent.length > 0) {
              assistantHistory.reasoning_content = reasoningContent
            }
          }
          currentMessages.push(assistantHistory)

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
              content: JSON.stringify(modelResultContent),
            })
          }

          const thisToolsTime = Date.now() - toolsStartTime
          toolsTime += thisToolsTime

          const nextPayload = {
            ...payload,
            messages: currentMessages,
          }

          if (
            typeof originalToolChoice === 'object' &&
            hasUsedForcedTool &&
            forcedTools.length > 0
          ) {
            const remainingTools = forcedTools.filter((tool) => !usedForcedTools.includes(tool))

            if (remainingTools.length > 0) {
              nextPayload.tool_choice = {
                type: 'function',
                function: { name: remainingTools[0] },
              }
              logger.info(`Forcing next tool: ${remainingTools[0]}`)
            } else {
              nextPayload.tool_choice = 'auto'
              logger.info('All forced tools have been used, switching to auto tool_choice')
            }
          }

          const nextModelStartTime = Date.now()
          currentResponse = await deepseek.chat.completions.create(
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

          const toolCallsResponse =
            currentResponse.choices[0]?.message?.tool_calls?.filter(isFunctionToolCall)
          if (typeof nextPayload.tool_choice === 'object' && toolCallsResponse?.length) {
            const result = trackForcedToolUsage(
              toolCallsResponse,
              nextPayload.tool_choice,
              logger,
              'deepseek',
              forcedTools,
              usedForcedTools
            )
            hasUsedForcedTool = result.hasUsedForcedTool
            usedForcedTools = result.usedForcedTools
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
            { model: request.model, provider: 'deepseek' }
          )
        }

        if (needsSchemaPass) {
          const { tools: _tools, tool_choice: _toolChoice, ...toolFreePayload } = payload
          const finalStartTime = Date.now()
          currentResponse = await deepseek.chat.completions.create(
            await prepareConversationGeneration(request, 'chat-completions', {
              ...toolFreePayload,
              messages: currentMessages,
              response_format: responseFormat,
            }),
            request.abortSignal ? { signal: request.abortSignal } : undefined
          )
          await requireJsonAnswer(currentResponse)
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
          content = currentResponse.choices[0]?.message?.content ?? ''
          usageMeter.record(currentResponse.usage)
          enrichLastModelSegmentFromChatCompletions(timeSegments, currentResponse, undefined, {
            model: request.model,
            provider: 'deepseek',
          })
        }
      } catch (error) {
        logger[providerFailureLogLevel(error, request.abortSignal)]('Error in Deepseek request:', {
          error,
        })
        throw error
      }

      const iterations = timeSegments.filter((segment) => segment.type === 'model').length

      if (request.stream) {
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
          initialCost: usageMeter.cost(sumToolCosts(toolResults)),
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

      logger[providerFailureLogLevel(error, request.abortSignal)]('Error in Deepseek request:', {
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
