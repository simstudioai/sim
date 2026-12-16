import { isRecordLike } from '@sim/utils/object'
import { requestSlackApi, slackArray } from '@/lib/internal/slack/client'

/** How long after it was posted a message can still prove who asked; covers Slack's retries. */
const DIRECT_ASK_MAX_AGE_MS = 15 * 60 * 1000
/** Clock difference allowed between Slack and this server. */
const CLOCK_SKEW_MS = 60 * 1000

export interface SlackDirectAsk {
  accessToken: string
  botUserId: string
  channelId: string
  messageTs: string
  /** The parent message, when the ask is a thread reply. */
  threadTs?: string
  userId: string
  text: string
  now?: number
}

export type SlackDirectAskResult =
  | { confirmed: true }
  | {
      confirmed: false
      reason: 'not_a_direct_ask' | 'expired' | 'missing_scope' | 'not_confirmed'
    }

const refuse = (reason: Extract<SlackDirectAskResult, { confirmed: false }>['reason']) =>
  ({ confirmed: false, reason }) as const

/**
 * Confirms with Slack that a person asked this bot something. A bot's creator knows its signing
 * secret and could sign an event naming anyone, so the message is read back from Slack and its
 * author and text compared. Only a direct message or a mention counts: someone posting in a channel
 * the bot watches has not asked it to act for them.
 */
export async function confirmSlackDirectAsk(
  ask: SlackDirectAsk,
  signal?: AbortSignal
): Promise<SlackDirectAskResult> {
  if (!ask.channelId.startsWith('D') && !ask.text.includes(`<@${ask.botUserId}>`))
    return refuse('not_a_direct_ask')
  const age = (ask.now ?? Date.now()) - Number(ask.messageTs) * 1000
  if (!(age >= -CLOCK_SKEW_MS && age <= DIRECT_ASK_MAX_AGE_MS)) return refuse('expired')

  const { status, data } = await requestSlackApi({
    accessToken: ask.accessToken,
    method: ask.threadTs ? 'conversations.replies' : 'conversations.history',
    httpMethod: 'GET',
    query: {
      channel: ask.channelId,
      ...(ask.threadTs ? { ts: ask.threadTs } : {}),
      oldest: ask.messageTs,
      latest: ask.messageTs,
      inclusive: 'true',
      limit: '2',
    },
    signal,
  })
  if (data.error === 'missing_scope') return refuse('missing_scope')
  if (status < 200 || status >= 300 || data.ok !== true) return refuse('not_confirmed')
  const message = slackArray(data, 'messages')?.find(
    (entry) => isRecordLike(entry) && entry.ts === ask.messageTs
  )
  if (
    !isRecordLike(message) ||
    message.user !== ask.userId ||
    message.text !== ask.text ||
    message.bot_id ||
    message.app_id ||
    message.edited
  )
    return refuse('not_confirmed')
  return { confirmed: true }
}
