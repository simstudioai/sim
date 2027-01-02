import { RESPONSE_STOPPED } from '@/components/chat/turn-notice'
import { MOTHERSHIP_ERROR_FALLBACK } from '@/lib/mothership/chat/error-tag'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { Terminal as TerminalTool } from '@/lib/mothership/generated/tool-catalog-v1'
import { assistantMessageHasRenderableContent } from '@/app/workspace/[workspaceId]/home/components/message-content'
import {
  credentialTagHasVisibleCard,
  parseLastCredentialTag,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'
import { splitTrailingTurnError } from '@/app/workspace/[workspaceId]/home/components/message-content/turn-error'
import type { ChatMessage } from '@/app/workspace/[workspaceId]/home/types'

/** How a finished turn ended, for `TurnStatus`. */
export function turnOutcome(message: ChatMessage | undefined): string {
  if (message?.role !== 'assistant') return ''
  const blocks = message.contentBlocks ?? []
  const last = blocks.at(-1)
  if (last?.type === 'stopped') return RESPONSE_STOPPED
  if (splitTrailingTurnError(last ? last.content : message.content))
    return MOTHERSHIP_ERROR_FALLBACK
  return assistantMessageHasRenderableContent(blocks, message.content ?? '') ? 'Sim replied' : ''
}

/**
 * What the latest turn is waiting on the user for, one line per kind, or `null`. The user's answer
 * starts a new message, so only the transcript's last message can be waiting.
 */
export function awaitingAnnouncement(
  message: ChatMessage | undefined,
  hasEditRole: boolean,
  requestMode: ChatMessage['requestMode']
): string | null {
  if (message?.role !== 'assistant') return null
  let waitsForUser = false
  let waitsInTerminal = false
  for (const block of message.contentBlocks ?? []) {
    const toolCall = block.toolCall
    if (!toolCall) continue
    if (toolCall.status === 'awaiting_approval') return 'Sim needs your permission to continue'
    if (toolCall.status !== 'executing') continue
    if (toolCall.name === WAIT_FOR_USER_TOOL) waitsForUser = true
    if (toolCall.name === TerminalTool.id && toolCall.params?.operation === 'handoff') {
      waitsInTerminal = true
    }
  }
  if (waitsInTerminal) return 'Sim is waiting for you in the terminal'
  if (waitsForUser) return 'Sim is waiting for you to continue'
  const content = message.content?.trim() ?? ''
  if (content.endsWith('</question>')) return 'Sim asked you a question'
  if (!content.endsWith('</credential>')) return null
  const credentials = parseLastCredentialTag(content)
  if (!credentials) return null
  return credentialTagHasVisibleCard(credentials, hasEditRole, message.requestMode ?? requestMode)
    ? 'Sim needs your input to continue'
    : null
}
