/**
 * OpenAI Chat Completions → agent-events-v1.
 *
 * Capability-honest: emits `thinking_delta` only when the vendor streams a
 * reasoning field on the delta (`reasoning_content`, `reasoning`, etc.).
 * Non-reasoning models stay text-only. Tool_call starts emit when a name is
 * known (ids are synthesized when the vendor omits them, so the assembled
 * request stays self-consistent). Tool-call argument deltas are accumulated
 * for tool-loop history.
 */

import { createLogger } from '@sim/logger'
import type { ChatCompletionChunk } from 'openai/resources/chat/completions'
import type { CompletionUsage } from 'openai/resources/completions'
import {
  captureProviderConversationStep,
  recordProviderConversationUsage,
} from '@/providers/conversation-history'
import { getChatCompletionConversationUsage } from '@/providers/openai-compat/conversation-usage'
import {
  getOpenRouterReasoningDetailText,
  type OpenRouterReasoningDetail,
} from '@/providers/openrouter/reasoning'
import type { AgentStreamEvent, TextDeltaTurn } from '@/providers/stream-events'
import { ensureToolCallId } from '@/providers/tool-call-id'
import type { ProviderRequest } from '@/providers/types'

export interface OpenAICompatAssembledToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

interface OpenAICompatStreamComplete {
  content: string
  thinking: string
  /** DeepSeek-style CoT field accumulated from deltas. */
  reasoning_content?: string
  /** Groq-style reasoning field accumulated from deltas. */
  reasoning?: string
  /** OpenRouter reasoning blocks accumulated without reordering or normalization. */
  reasoning_details?: OpenRouterReasoningDetail[]
  usage: CompletionUsage
  /** Assembled when emitToolCallStarts is true (id + name + args). */
  toolCalls?: OpenAICompatAssembledToolCall[]
  /** Last finish_reason observed on the stream (e.g. `tool_calls`, `stop`, `length`). */
  finishReason?: string
}

export interface CreateOpenAICompatibleAgentEventStreamOptions {
  providerName: string
  request?: ProviderRequest
  /** Normalizes vendor content blocks into answer text; string deltas are the default. */
  extractContent?: (content: unknown) => string
  /** Converts vendor usage counters into cache-inclusive OpenAI usage before recording them. */
  normalizeUsage?: (usage: CompletionUsage) => CompletionUsage
  /** Tag for answer text (default `final`). */
  turn?: TextDeltaTurn
  /** Emit tool_call_start from delta.tool_calls when id+name known. Default false for no-tools path. */
  emitToolCallStarts?: boolean
  /** Throws on an answer the caller rejects, before it is saved to conversation history. */
  assertContent?: (content: string) => void
  onComplete?: (result: OpenAICompatStreamComplete) => void
}

/**
 * Chat Completions delta plus the vendor reasoning extensions the OpenAI SDK
 * types don't carry (DeepSeek `reasoning_content`; Groq/OpenRouter `reasoning`
 * as a string or `{ text }` object). All extensions are optional, so SDK
 * deltas assign to this without casts.
 */
type CompatChunkDelta = ChatCompletionChunk.Choice.Delta & {
  reasoning_content?: string
  reasoning?: string | { text?: string }
}

export type OpenRouterChatCompletionChunk = ChatCompletionChunk & {
  choices: Array<
    ChatCompletionChunk.Choice & {
      delta: CompatChunkDelta & {
        reasoning_details?: OpenRouterReasoningDetail[]
      }
    }
  >
}

interface CompatStreamExtension {
  error?: string | { message?: string }
  x_groq?: {
    usage?: CompletionUsage
    error?: string | { message?: string }
  }
}

function extractDeltaReasoning(delta: CompatChunkDelta | undefined): {
  text: string
  reasoning_content?: string
  reasoning?: string
} {
  if (!delta) return { text: '' }

  if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
    return { text: delta.reasoning_content, reasoning_content: delta.reasoning_content }
  }
  if (typeof delta.reasoning === 'string' && delta.reasoning) {
    return { text: delta.reasoning, reasoning: delta.reasoning }
  }
  if (
    delta.reasoning &&
    typeof delta.reasoning === 'object' &&
    typeof delta.reasoning.text === 'string'
  ) {
    const text = delta.reasoning.text
    return { text, reasoning: text }
  }
  return { text: '' }
}

/**
 * Converts an OpenAI-compatible chat.completions stream into an in-process
 * {@link AgentStreamEvent} object stream.
 */
export function createOpenAICompatibleAgentEventStream(
  stream: AsyncIterable<ChatCompletionChunk>,
  options: CreateOpenAICompatibleAgentEventStreamOptions
): ReadableStream<AgentStreamEvent> {
  const { providerName, turn = 'final', emitToolCallStarts = false, onComplete } = options
  const streamLogger = createLogger(`${providerName}Utils`)
  let cancelled = false
  let streamIterator: AsyncIterator<ChatCompletionChunk> | undefined

  return new ReadableStream<AgentStreamEvent>({
    async start(controller) {
      let fullContent = ''
      let fullThinking = ''
      let reasoningContent = ''
      let reasoning = ''
      const reasoningDetails: OpenRouterReasoningDetail[] = []
      let promptTokens = 0
      let completionTokens = 0
      let totalTokens = 0
      let nativeUsage: CompletionUsage | undefined
      let finishReason: string | undefined
      const seenToolIds = new Set<string>()
      const toolBuffers = new Map<
        number,
        { id?: string; name?: string; args: string; started: boolean }
      >()

      try {
        streamIterator = stream[Symbol.asyncIterator]()
        while (true) {
          const next = await streamIterator.next()
          if (next.done || cancelled) break
          const chunk = next.value
          const extension = chunk as ChatCompletionChunk & CompatStreamExtension
          if (extension.error) {
            const message =
              typeof extension.error === 'string' ? extension.error : extension.error.message
            throw new Error(message || `${providerName} stream error`)
          }
          if (extension.x_groq?.error) {
            const message =
              typeof extension.x_groq.error === 'string'
                ? extension.x_groq.error
                : extension.x_groq.error.message
            throw new Error(message || 'Groq stream error')
          }
          /**
           * Groq puts stream usage under `x_groq.usage` on the final chunk
           * instead of the OpenAI `usage` field; accept either shape.
           */
          const rawUsage = chunk.usage ?? extension.x_groq?.usage
          const usage =
            rawUsage && options.normalizeUsage ? options.normalizeUsage(rawUsage) : rawUsage
          if (usage) {
            nativeUsage = usage
            promptTokens = usage.prompt_tokens ?? 0
            completionTokens = usage.completion_tokens ?? 0
            totalTokens = usage.total_tokens ?? 0
          }

          const choice = chunk.choices?.[0]
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason
          }
          const delta: CompatChunkDelta | undefined = choice?.delta
          const openRouterDelta = (chunk as OpenRouterChatCompletionChunk).choices?.[0]?.delta
          const chunkReasoningDetails = Array.isArray(openRouterDelta?.reasoning_details)
            ? openRouterDelta.reasoning_details
            : []
          let structuredThinking = ''
          for (const detail of chunkReasoningDetails) {
            reasoningDetails.push(detail)
            const text = getOpenRouterReasoningDetailText(detail)
            if (text) {
              structuredThinking += text
              controller.enqueue({ type: 'thinking_delta', text })
            }
          }
          fullThinking += structuredThinking

          const extracted = extractDeltaReasoning(delta)
          if (extracted.text) {
            if (extracted.reasoning_content) reasoningContent += extracted.reasoning_content
            if (extracted.reasoning) reasoning += extracted.reasoning
            if (!structuredThinking) {
              fullThinking += extracted.text
              controller.enqueue({ type: 'thinking_delta', text: extracted.text })
            }
          }

          const content = options.extractContent
            ? options.extractContent(delta?.content)
            : typeof delta?.content === 'string'
              ? delta.content
              : ''
          if (content) {
            fullContent += content
            controller.enqueue({ type: 'text_delta', text: content, turn })
          }

          if (emitToolCallStarts && Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              // Loose vendors omit index on single-call streams; default to slot 0.
              const index = typeof tc.index === 'number' ? tc.index : 0
              const buf = toolBuffers.get(index) ?? {
                id: undefined,
                name: undefined,
                args: '',
                started: false,
              }
              /**
               * Never rename a call whose start already went out — a vendor id
               * arriving after a synthesized one would orphan the emitted
               * tool_call_start (its end would carry a different id).
               */
              if (tc.id && !buf.started) buf.id = tc.id
              if (tc.function?.name) buf.name = tc.function.name
              /**
               * Some compat vendors stream tool calls without ids. Synthesize
               * an execution-local id as soon as the name is known so the call
               * is not dropped — the assembled request only needs ids that are
               * self-consistent between `tool_calls` and `tool` messages.
               */
              if (!buf.id && buf.name) {
                buf.id = ensureToolCallId(undefined, providerName.toLowerCase())
              }
              if (typeof tc.function?.arguments === 'string') {
                buf.args += tc.function.arguments
              }
              toolBuffers.set(index, buf)

              if (buf.id && buf.name && !buf.started && !seenToolIds.has(buf.id)) {
                buf.started = true
                seenToolIds.add(buf.id)
                controller.enqueue({ type: 'tool_call_start', id: buf.id, name: buf.name })
              }
            }
          }
        }

        if (cancelled) return
        if (onComplete || options.request) {
          if (promptTokens === 0 && completionTokens === 0) {
            streamLogger.warn(`${providerName} stream completed without usage data`)
          }
          const toolCalls: OpenAICompatAssembledToolCall[] = []
          if (emitToolCallStarts) {
            for (const [, buf] of [...toolBuffers.entries()].sort(([a], [b]) => a - b)) {
              if (!buf.id || !buf.name) continue
              toolCalls.push({
                id: buf.id,
                type: 'function',
                function: { name: buf.name, arguments: buf.args || '{}' },
              })
            }
          }
          try {
            options.assertContent?.(fullContent)
          } catch (error) {
            if (options.request) {
              await recordProviderConversationUsage(
                options.request,
                getChatCompletionConversationUsage(nativeUsage)
              )
            }
            throw error
          }
          if (options.request && !emitToolCallStarts) {
            await captureProviderConversationStep(
              options.request,
              'chat-completions',
              {
                role: 'assistant',
                content: fullContent,
                ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
                ...(reasoning ? { reasoning } : {}),
                ...(reasoningDetails.length ? { reasoning_details: reasoningDetails } : {}),
              },
              getChatCompletionConversationUsage(nativeUsage)
            )
          }
          onComplete?.({
            content: fullContent,
            thinking: fullThinking,
            ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
            ...(reasoning ? { reasoning } : {}),
            ...(reasoningDetails.length > 0 ? { reasoning_details: reasoningDetails } : {}),
            usage: {
              ...nativeUsage,
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: totalTokens || promptTokens + completionTokens,
            },
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
            ...(finishReason ? { finishReason } : {}),
          })
        }

        controller.close()
      } catch (error) {
        if (!cancelled) {
          controller.error(error)
        }
      }
    },
    async cancel() {
      cancelled = true
      await streamIterator?.return?.()
    },
  })
}
