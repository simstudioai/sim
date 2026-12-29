'use client'

import { useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { filterUndefined } from '@sim/utils/object'
import {
  anyToolCallRunning,
  applyToolCallPhase,
  settleRunningToolCalls,
  snapshotToolCalls,
  toolCallKey,
} from '@/components/agent-stream/tool-call-lifecycle'
import { readSSEEvents } from '@/lib/core/utils/sse'
import { isUserFileWithMetadata } from '@/lib/core/utils/user-file'
import {
  isChatChunkFrame,
  isChatChunkResetFrame,
  isChatErrorFrame,
  isChatFinalFrame,
  isChatOutputFrame,
  isChatStreamErrorFrame,
  isChatThinkingFrame,
  isChatToolFrame,
} from '@/lib/workflows/streaming/agent-stream-protocol'
import { scopeOutputBlockId } from '@/lib/workflows/streaming/output-selector'
import type {
  ChatFile,
  ChatMessage,
  ChatNotice,
  ChatToolCall,
} from '@/app/(interfaces)/chat/components/message/message'
import {
  CHAT_ERROR_MESSAGES,
  CHAT_INCOMPLETE_NOTICE,
  CHAT_STOPPED_NOTICE,
} from '@/app/(interfaces)/chat/constants'

const logger = createLogger('UseChatStreaming')

/** Separates file attachments from visible output, omitting empty containers. */
function extractChatOutput(value: unknown, files: Map<string, ChatFile>): unknown {
  if (value === null || value === undefined) return value
  if (isUserFileWithMetadata(value)) {
    files.set(value.id, {
      id: value.id,
      name: value.name,
      url: value.url,
      key: value.key,
      size: value.size,
      type: value.type,
      context: value.context,
      base64: value.base64,
    })
    return undefined
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => extractChatOutput(item, files))
      .filter((item) => item !== undefined)
    return items.length > 0 ? items : undefined
  }
  if (typeof value === 'object') {
    const content = filterUndefined(
      Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, extractChatOutput(entry, files)])
      )
    )
    return Object.keys(content).length > 0 ? content : undefined
  }
  return value
}

function formatChatOutput(value: unknown, files: Map<string, ChatFile>): string {
  const content = extractChatOutput(value, files)
  if (content === null || content === undefined) return ''
  if (typeof content === 'string') return content
  if (typeof content === 'object') {
    return `\`\`\`json\n${JSON.stringify(content, null, 2)}\n\`\`\``
  }
  return String(content)
}

export interface StreamingOptions {
  outputConfigs?: Array<{ workflowId?: string; blockId: string; path?: string }>
  /**
   * Shared AbortController for fetch + SSE body reads. When provided (preferred),
   * Stop aborts the in-flight request server-side as well as the reader.
   */
  abortController?: AbortController
}

/** Client-side view of the `final` frame's opaque `data` payload. */
interface ChatFinalData {
  success?: boolean
  error?: string | { message?: string }
  output?: Record<string, Record<string, unknown>>
}

export function useChatStreaming() {
  const [isStreamingResponse, setIsStreamingResponse] = useState(false)
  const abortControllerRef = useRef<AbortController | null>(null)
  const accumulatedTextRef = useRef<string>('')
  const accumulatedThinkingRef = useRef<string>('')
  const accumulatedToolCallsRef = useRef<ChatToolCall[]>([])

  const stopStreaming = (setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null

      const latestContent = accumulatedTextRef.current
      const latestThinking = accumulatedThinkingRef.current
      const latestTools = accumulatedToolCallsRef.current.map((tool) =>
        tool.status === 'running' ? { ...tool, status: 'cancelled' as const } : tool
      )

      setMessages((prev) => {
        const lastMessage = prev[prev.length - 1]

        if (lastMessage && lastMessage.type === 'assistant') {
          return [
            ...prev.slice(0, -1),
            {
              ...lastMessage,
              content: latestContent || lastMessage.content,
              notice: CHAT_STOPPED_NOTICE,
              // Preserve any thinking / tools received before Stop.
              thinking: latestThinking || lastMessage.thinking,
              toolCalls: latestTools.length > 0 ? latestTools : lastMessage.toolCalls,
              isStreaming: false,
              isThinkingStreaming: false,
              isToolStreaming: false,
            },
          ]
        }

        // Stopped before the reply began: the turn still ends, so the message isn't left unanswered.
        if (lastMessage?.type === 'user') {
          return [
            ...prev,
            {
              id: generateId(),
              content: '',
              type: 'assistant',
              timestamp: new Date(),
              notice: CHAT_STOPPED_NOTICE,
            },
          ]
        }

        return prev
      })

      setIsStreamingResponse(false)
    }
  }

  const handleStreamedResponse = async (
    response: Response,
    setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>,
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>,
    scrollToBottom: () => void,
    streamingOptions?: StreamingOptions
  ) => {
    logger.info('[useChatStreaming] handleStreamedResponse called')
    setIsStreamingResponse(true)
    accumulatedTextRef.current = ''
    accumulatedThinkingRef.current = ''
    accumulatedToolCallsRef.current = []

    if (streamingOptions?.abortController) {
      abortControllerRef.current = streamingOptions.abortController
    } else if (!abortControllerRef.current) {
      abortControllerRef.current = new AbortController()
    }

    if (!response.body) {
      setIsLoading(false)
      setIsStreamingResponse(false)
      return
    }

    /**
     * Answer text tracked per block so a `chunk_reset` (dual-gated streams:
     * a live-streamed turn resolved to tool calls) can clear one block's
     * contribution. `accumulatedText` is re-derived on every mutation —
     * cross-block separators arrive baked into the chunks.
     */
    const blockTextOrder: string[] = []
    const blockTextSegments = new Map<string, string>()
    const outputFiles = new Map<string, ChatFile>()
    let accumulatedText = ''
    const recomputeAccumulatedText = () => {
      accumulatedText = blockTextOrder.map((id) => blockTextSegments.get(id) ?? '').join('')
      accumulatedTextRef.current = accumulatedText
    }
    let accumulatedThinking = ''
    let isThinkingStreaming = false
    const toolCallsMap = new Map<string, ChatToolCall>()
    const toolCallOrder: string[] = []

    const syncToolCallsRef = () => {
      accumulatedToolCallsRef.current = snapshotToolCalls(toolCallOrder, toolCallsMap) ?? []
    }

    const messageId = generateId()

    const UI_BATCH_MAX_MS = 50
    let uiDirty = false
    let uiRAF: number | null = null
    let uiTimer: ReturnType<typeof setTimeout> | null = null
    let lastUIFlush = 0

    const flushUI = () => {
      if (uiRAF !== null) {
        cancelAnimationFrame(uiRAF)
        uiRAF = null
      }
      if (uiTimer !== null) {
        clearTimeout(uiTimer)
        uiTimer = null
      }
      if (!uiDirty) return
      uiDirty = false
      lastUIFlush = performance.now()
      const contentSnapshot = accumulatedText
      const thinkingSnapshot = accumulatedThinking
      const thinkingStreamingSnapshot = isThinkingStreaming
      const toolCallsSnapshot = snapshotToolCalls(toolCallOrder, toolCallsMap)
      const toolStreamingSnapshot = anyToolCallRunning(toolCallsMap)
      const filesSnapshot = Array.from(outputFiles.values())
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== messageId) return msg
          if (!msg.isStreaming) return msg
          return {
            ...msg,
            content: contentSnapshot,
            thinking: thinkingSnapshot || undefined,
            isThinkingStreaming: thinkingStreamingSnapshot,
            toolCalls: toolCallsSnapshot,
            isToolStreaming: toolStreamingSnapshot,
            files: filesSnapshot.length > 0 ? filesSnapshot : undefined,
          }
        })
      )
      // Caller supplies a stick-to-bottom-aware scroller (no-ops if user scrolled away).
      requestAnimationFrame(() => {
        scrollToBottom()
      })
    }

    const scheduleUIFlush = () => {
      if (uiRAF !== null) return
      const elapsed = performance.now() - lastUIFlush
      if (elapsed >= UI_BATCH_MAX_MS) {
        flushUI()
        return
      }
      uiRAF = requestAnimationFrame(flushUI)
      if (uiTimer === null) {
        uiTimer = setTimeout(flushUI, Math.max(0, UI_BATCH_MAX_MS - elapsed))
      }
    }
    setMessages((prev) => [
      ...prev,
      {
        id: messageId,
        content: '',
        type: 'assistant',
        timestamp: new Date(),
        isStreaming: true,
      },
    ])

    setIsLoading(false)

    let terminated = false
    // Capture before Stop nulls abortControllerRef; needed when the reader
    // resolves on abort instead of throwing AbortError.
    const streamAbortSignal = abortControllerRef.current!.signal

    try {
      await readSSEEvents<Record<string, unknown>>(response.body, {
        signal: streamAbortSignal,
        onParseError: (_data, parseError) => {
          logger.error('Error parsing stream data:', parseError)
        },
        onEvent: async (json) => {
          if (isChatErrorFrame(json)) {
            // User Stop aborts the fetch; the server often still emits a terminal
            // `{ event: 'error', error: 'Client cancelled request' }` before the
            // SSE reader finishes. Do not overwrite the stop notice.
            if (streamAbortSignal.aborted) {
              settleRunningToolCalls(toolCallsMap, 'cancelled')
              syncToolCallsRef()
              const toolsSnapshot = snapshotToolCalls(toolCallOrder, toolCallsMap)
              setMessages((prev) =>
                prev.map((msg) =>
                  msg.id === messageId
                    ? {
                        ...msg,
                        isStreaming: false,
                        isThinkingStreaming: false,
                        isToolStreaming: false,
                        thinking: accumulatedThinking || msg.thinking,
                        toolCalls: toolsSnapshot ?? msg.toolCalls,
                      }
                    : msg
                )
              )
              setIsLoading(false)
              terminated = true
              return true
            }

            const errorMessage = json.error || CHAT_ERROR_MESSAGES.GENERIC_ERROR
            const hasPartialReply = Boolean(accumulatedText.trim()) || outputFiles.size > 0
            settleRunningToolCalls(toolCallsMap, 'error')
            syncToolCallsRef()
            const toolsSnapshot = snapshotToolCalls(toolCallOrder, toolCallsMap)
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === messageId
                  ? {
                      ...msg,
                      content: hasPartialReply ? accumulatedText : errorMessage,
                      notice: hasPartialReply ? CHAT_INCOMPLETE_NOTICE : undefined,
                      files: outputFiles.size > 0 ? Array.from(outputFiles.values()) : undefined,
                      thinking: accumulatedThinking || msg.thinking,
                      toolCalls: toolsSnapshot ?? msg.toolCalls,
                      isStreaming: false,
                      isThinkingStreaming: false,
                      isToolStreaming: false,
                      type: 'assistant' as const,
                    }
                  : msg
              )
            )
            setIsLoading(false)
            terminated = true
            return true
          }

          if (isChatStreamErrorFrame(json)) {
            // Non-terminal mid-block read issue: keep streaming. The legacy
            // client ignored these frames; log only — never repurpose the
            // thinking lane for error text.
            logger.warn('[useChatStreaming] Non-terminal stream_error', {
              blockId: json.blockId,
              error: json.error || 'A streaming error occurred',
            })
            return false
          }

          if (isChatThinkingFrame(json)) {
            accumulatedThinking += json.data
            accumulatedThinkingRef.current = accumulatedThinking
            isThinkingStreaming = true
            uiDirty = true
            scheduleUIFlush()
            return false
          }

          if (isChatToolFrame(json)) {
            const { blockId } = json
            // Tools starting means the turn's thinking phase is over — settle
            // the thinking chrome (it re-opens if more thinking streams later).
            if (json.phase === 'start' && isThinkingStreaming) {
              isThinkingStreaming = false
            }
            applyToolCallPhase(
              toolCallsMap,
              toolCallOrder,
              {
                key: toolCallKey(blockId, json.id),
                id: json.id,
                name: json.name,
                phase: json.phase,
                status: json.status,
              },
              (tool): ChatToolCall => ({
                ...tool,
                blockId,
                displayName: tool.displayName ?? tool.name,
              })
            )
            syncToolCallsRef()
            uiDirty = true
            scheduleUIFlush()
            return false
          }

          if (isChatOutputFrame(json)) {
            const content = formatChatOutput(json.data, outputFiles)
            if (content.trim()) {
              if (!blockTextSegments.has(json.blockId)) {
                blockTextOrder.push(json.blockId)
              }
              const previous = blockTextSegments.get(json.blockId) ?? ''
              const separator = accumulatedText.trim() ? '\n\n' : ''
              blockTextSegments.set(json.blockId, previous + separator + content)
              recomputeAccumulatedText()
            }
            uiDirty = true
            scheduleUIFlush()
            return false
          }

          if (isChatFinalFrame(json)) {
            flushUI()
            const finalData = json.data as ChatFinalData
            isThinkingStreaming = false
            // A failed run can still terminate with `final` (success: false) —
            // straggler running chips must not settle green in that case.
            settleRunningToolCalls(toolCallsMap, finalData.success === false ? 'error' : 'success')
            syncToolCallsRef()
            const toolsSnapshot = snapshotToolCalls(toolCallOrder, toolCallsMap)

            const outputConfigs = streamingOptions?.outputConfigs
            const formattedOutputs: string[] = []
            const getOutputValue = (blockOutputs: Record<string, unknown>, path?: string) => {
              if (!path || path === 'content') {
                if (blockOutputs.content !== undefined) return blockOutputs.content
                if (blockOutputs.result !== undefined) return blockOutputs.result
                return blockOutputs
              }

              if (blockOutputs[path] !== undefined) {
                return blockOutputs[path]
              }

              if (path.includes('.')) {
                return path.split('.').reduce<unknown>((current, segment) => {
                  if (current && typeof current === 'object' && segment in current) {
                    return (current as Record<string, unknown>)[segment]
                  }
                  return undefined
                }, blockOutputs)
              }

              return undefined
            }

            if (outputConfigs?.length && finalData.output) {
              for (const config of outputConfigs) {
                const outputBlockId = config.workflowId
                  ? scopeOutputBlockId(config.workflowId, config.blockId)
                  : config.blockId
                const blockOutputs = finalData.output[outputBlockId]
                if (!blockOutputs) continue

                const value = getOutputValue(blockOutputs, config.path)

                const formatted = formatChatOutput(value, outputFiles)
                if (formatted) {
                  formattedOutputs.push(formatted)
                }
              }
            }

            let finalContent = accumulatedText
            let notice: ChatNotice | undefined

            if (formattedOutputs.length > 0) {
              const nonEmptyOutputs = formattedOutputs.filter((output) => output.trim())
              if (nonEmptyOutputs.length > 0) {
                const combinedOutputs = nonEmptyOutputs.join('\n\n')
                finalContent = finalContent
                  ? `${finalContent.trim()}\n\n${combinedOutputs}`
                  : combinedOutputs
              }
            }

            const errorText =
              typeof finalData.error === 'string' ? finalData.error : finalData.error?.message

            const isEmptyReply = !finalContent && outputFiles.size === 0

            if (isEmptyReply && errorText) {
              finalContent = errorText
            } else if (finalData.success === false) {
              notice = CHAT_INCOMPLETE_NOTICE
            } else if (
              isEmptyReply &&
              !outputConfigs?.length &&
              finalData.success &&
              finalData.output
            ) {
              finalContent =
                Object.values(finalData.output)
                  .map((block) => formatChatOutput(block, outputFiles).trim())
                  .filter(Boolean)[0] ?? ''
            }

            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === messageId
                  ? {
                      ...msg,
                      isStreaming: false,
                      isThinkingStreaming: false,
                      isToolStreaming: false,
                      content: finalContent ?? msg.content,
                      notice,
                      thinking: accumulatedThinking || msg.thinking,
                      toolCalls: toolsSnapshot ?? msg.toolCalls,
                      files: outputFiles.size > 0 ? Array.from(outputFiles.values()) : undefined,
                    }
                  : msg
              )
            )

            terminated = true
            return true
          }

          if (isChatChunkResetFrame(json)) {
            // The block's live-streamed text belonged to an intermediate turn
            // (tool calls follow); drop it — the final turn re-streams after.
            // Remove the block from the order too: its re-streamed text
            // re-registers at the end, keeping render order = arrival order
            // (the server re-computes the cross-block separator on re-stream).
            const { blockId } = json
            if (blockTextSegments.has(blockId)) {
              blockTextSegments.delete(blockId)
              const orderIndex = blockTextOrder.indexOf(blockId)
              if (orderIndex !== -1) {
                blockTextOrder.splice(orderIndex, 1)
              }
              recomputeAccumulatedText()
              uiDirty = true
              scheduleUIFlush()
            }
            return false
          }

          // Answer text only — never append thinking/tool/unknown chunk frames blindly.
          if (isChatChunkFrame(json)) {
            const { blockId, chunk: contentChunk } = json

            // First answer chunk settles thinking chrome (still visible, no longer “live”).
            if (isThinkingStreaming) {
              isThinkingStreaming = false
            }

            if (!blockTextSegments.has(blockId)) {
              blockTextOrder.push(blockId)
              blockTextSegments.set(blockId, '')
            }
            blockTextSegments.set(blockId, blockTextSegments.get(blockId)! + contentChunk)
            recomputeAccumulatedText()
            logger.debug('[useChatStreaming] Received chunk', {
              blockId,
              chunkLength: contentChunk.length,
              totalLength: accumulatedText.length,
              messageId,
              chunk: contentChunk.substring(0, 20),
            })
            uiDirty = true
            scheduleUIFlush()
          }
        },
      })

      if (!terminated) {
        flushUI()
        // Stream closed without a terminal final/error frame (abrupt disconnect,
        // or only non-terminal stream_error). Clear live chrome so the UI does not
        // stay stuck in a streaming/loading state.
        const wasAborted = streamAbortSignal.aborted
        settleRunningToolCalls(toolCallsMap, wasAborted ? 'cancelled' : 'error')
        syncToolCallsRef()
        isThinkingStreaming = false
        const toolsSnapshot = snapshotToolCalls(toolCallOrder, toolCallsMap)
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === messageId
              ? {
                  ...msg,
                  isStreaming: false,
                  isThinkingStreaming: false,
                  isToolStreaming: false,
                  content: accumulatedText || msg.content,
                  // stopStreaming already set the stop notice; do not clobber it.
                  notice: wasAborted ? msg.notice : CHAT_INCOMPLETE_NOTICE,
                  thinking: accumulatedThinking || msg.thinking,
                  toolCalls: toolsSnapshot ?? msg.toolCalls,
                }
              : msg
          )
        )
      }
    } catch (error) {
      // Stop aborts the shared fetch controller, so the body read throws. Expected, not a failure.
      const wasAborted = streamAbortSignal.aborted
      if (wasAborted) {
        logger.info('Stream aborted by user')
        settleRunningToolCalls(toolCallsMap, 'cancelled')
      } else {
        logger.error('Error processing stream:', error)
        settleRunningToolCalls(toolCallsMap, 'error')
      }
      syncToolCallsRef()
      flushUI()
      const toolsSnapshot = snapshotToolCalls(toolCallOrder, toolCallsMap)
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId
            ? {
                ...msg,
                // stopStreaming already set the stop notice; do not clobber it.
                notice: wasAborted ? msg.notice : CHAT_INCOMPLETE_NOTICE,
                isStreaming: false,
                isThinkingStreaming: false,
                isToolStreaming: false,
                thinking: accumulatedThinking || msg.thinking,
                toolCalls: toolsSnapshot ?? msg.toolCalls,
              }
            : msg
        )
      )
    } finally {
      if (uiRAF !== null) cancelAnimationFrame(uiRAF)
      if (uiTimer !== null) clearTimeout(uiTimer)
      setIsStreamingResponse(false)
      abortControllerRef.current = null

      // Stick-to-bottom-aware; no-ops if the user scrolled away mid-stream.
      setTimeout(() => {
        scrollToBottom()
      }, 300)
    }
  }

  return {
    isStreamingResponse,
    abortControllerRef,
    stopStreaming,
    handleStreamedResponse,
  }
}
