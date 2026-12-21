import { settledAnswerPrefix, stripInteractiveCards } from '@/lib/mothership/chat/answer-text'
import {
  MothershipStreamV1EventType,
  MothershipStreamV1TextChannel,
} from '@/lib/mothership/generated/mothership-stream-v1'
import {
  isToolCallStreamEvent,
  isToolResultStreamEvent,
} from '@/lib/mothership/request/session/contract'
import type { StreamEvent, ToolCallSummary } from '@/lib/mothership/request/types'
import {
  resolveSearchChatCitations,
  searchChatEvidence,
} from '@/ee/sim-search/application/chat-citations'
import { isResolvedSecretModelContentUnchanged } from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/** `reset` discards the chunks before it: they were not part of the answer. */
export type SearchChatAnswerUpdate = { type: 'chunk'; content: string } | { type: 'reset' }

/**
 * Turns a running answer into the text a caller may already read, presented as the finished answer
 * presents it. The chunks since the last `reset` are always a prefix of the finished answer, and
 * equal it once {@link finish} has run.
 */
export function createSearchChatAnswerStream(
  registry: ResolvedSecretTraceRegistry,
  emit: (update: SearchChatAnswerUpdate) => void
) {
  const tools = new Map<string, Pick<ToolCallSummary, 'name' | 'status' | 'result'>>()
  let evidence = searchChatEvidence([])
  let written = ''
  let sent = ''

  const send = (content: string) => {
    if (content === sent) return
    if (!content.startsWith(sent)) {
      emit({ type: 'reset' })
      sent = ''
    }
    if (content) emit({ type: 'chunk', content: content.slice(sent.length) })
    sent = content
  }

  return {
    onEvent(event: StreamEvent): void {
      /** Kept in the order of the calls, as the finished answer reads them. */
      if (isToolCallStreamEvent(event) && !tools.has(event.payload.toolCallId))
        tools.set(event.payload.toolCallId, { name: event.payload.toolName, status: 'pending' })
      if (isToolResultStreamEvent(event)) {
        const { toolCallId, toolName, success, output } = event.payload
        tools.set(toolCallId, {
          name: toolName,
          status: success ? 'success' : 'error',
          result: output,
        })
        evidence = searchChatEvidence(tools.values())
        return
      }
      if (event.scope?.lane === 'subagent') return
      /** The worker keeps only the text written after the last tool call as the answer. */
      if (isToolCallStreamEvent(event)) {
        if (event.payload.replay) return
        written = ''
        send('')
        return
      }
      if (
        event.type !== MothershipStreamV1EventType.text ||
        event.payload.channel !== MothershipStreamV1TextChannel.assistant
      )
        return
      written += event.payload.text
      /** A protected value can arrive in parts, so with any in play only the finished answer is sent. */
      if (registry.getActiveMatches().length > 0) return
      const { content } = resolveSearchChatCitations(
        /** Taking a card or reasoning out can leave an open tag that crossed it, so it is checked again. */
        settledAnswerPrefix(stripInteractiveCards(settledAnswerPrefix(written))),
        evidence
      )
      if (content.startsWith(sent) && isResolvedSecretModelContentUnchanged(content, registry))
        send(content)
    },
    /** Sends what is left of the finished answer. */
    finish: send,
  }
}
