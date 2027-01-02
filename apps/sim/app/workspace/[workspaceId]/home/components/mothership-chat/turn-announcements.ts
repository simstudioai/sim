import { RESPONSE_STOPPED } from '@/components/chat/turn-notice'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { assistantMessageHasRenderableContent } from '@/app/workspace/[workspaceId]/home/components/message-content'
import {
  credentialTagHasVisibleCard,
  parseLastCredentialTag,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'
import {
  splitTrailingTurnError,
  TURN_ERROR_FALLBACK,
} from '@/app/workspace/[workspaceId]/home/components/message-content/turn-error'
import type { ChatMessage } from '@/app/workspace/[workspaceId]/home/types'

/** How a finished turn ended, for `TurnStatus`. */
export function turnOutcome(message: ChatMessage | undefined): string {
  if (message?.role !== 'assistant') return ''
  const blocks = message.contentBlocks ?? []
  const last = blocks.at(-1)
  if (last?.type === 'stopped') return RESPONSE_STOPPED
  if (splitTrailingTurnError(last ? last.content : message.content)) return TURN_ERROR_FALLBACK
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
  for (const block of message.contentBlocks ?? []) {
    const toolCall = block.toolCall
    if (!toolCall) continue
    if (toolCall.status === 'awaiting_approval') return 'Sim needs your permission to continue'
    if (toolCall.name === WAIT_FOR_USER_TOOL && toolCall.status === 'executing') waitsForUser = true
  }
  if (waitsForUser) return 'Sim is waiting for you to continue'
  const content = message.content?.trim() ?? ''
  if (content.endsWith('</question>')) return 'Sim asked you a question'
  if (!content.endsWith('</credential>')) return null
  const credentials = parseLastCredentialTag(content)
  if (!credentials) return null
  if (credentials.some((item) => item.type === 'browser_takeover')) {
    return 'Sim is waiting for you in the browser'
  }
  if (credentials.some((item) => item.type === 'terminal_handoff')) {
    return 'Sim is waiting for you in the terminal'
  }
  return credentialTagHasVisibleCard(credentials, hasEditRole, message.requestMode ?? requestMode)
    ? 'Sim needs your input to continue'
    : null
}
