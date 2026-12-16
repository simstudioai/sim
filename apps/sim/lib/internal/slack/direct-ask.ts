import type { ExternalUserSubject } from '@sim/auth/principal'
import { sha256Hex } from '@sim/security/hash'
import { isRecordLike } from '@sim/utils/object'
import { requestSlackApi, slackArray, slackOk, slackString } from '@/lib/internal/slack/client'
import type { SlackAsk } from '@/executor/types'

/** How recent a message must be when its event arrives; covers Slack's delivery retries. */
const MAX_AGE_MS = 15 * 60 * 1000
/** Clock difference allowed between Slack and this server. */
const CLOCK_SKEW_MS = 60 * 1000

export type SlackDirectAskResult =
  | 'confirmed'
  | 'not_a_direct_ask'
  | 'missing_scope'
  | 'bot_disconnected'
  | 'not_confirmed'
  | 'unavailable'

/** Slack errors that say the bot's token no longer works. */
const DISCONNECTED = new Set([
  'account_inactive',
  'invalid_auth',
  'not_authed',
  'token_expired',
  'token_revoked',
])
/** Slack errors that say the bot cannot read this message, rather than that Slack is failing. */
const UNREADABLE = new Set(['channel_not_found', 'not_in_channel', 'thread_not_found'])

/**
 * Confirms with Slack that a person asked this bot something. A bot's creator knows its signing
 * secret and could sign an event naming anyone, so the message is read back from Slack and its
 * author and text compared. The token must be a bot's: with a person's own token, a message to that
 * person would pass as asking the bot. Only a direct message or a mention counts, since someone
 * posting in a channel the bot watches has not asked it to act for them.
 */
export async function confirmSlackDirectAsk(
  accessToken: string,
  asker: Pick<ExternalUserSubject, 'tenantId' | 'subjectId'>,
  ask: SlackAsk
): Promise<SlackDirectAskResult> {
  const age = ask.receivedAt - Number(ask.messageTs) * 1000
  if (!(age >= -CLOCK_SKEW_MS && age <= MAX_AGE_MS)) return 'not_confirmed'

  const [auth, read] = await Promise.all([
    requestSlackApi({ accessToken, method: 'auth.test' }),
    requestSlackApi({
      accessToken,
      method: ask.threadTs ? 'conversations.replies' : 'conversations.history',
      httpMethod: 'GET',
      query: {
        channel: ask.channelId,
        ...(ask.threadTs ? { ts: ask.threadTs } : {}),
        oldest: ask.messageTs,
        latest: ask.messageTs,
        inclusive: 'true',
        limit: 2,
      },
    }),
  ]).catch(() => [])
  if (!auth || !read) return 'unavailable'
  if (!slackOk(auth.data))
    return DISCONNECTED.has(slackString(auth.data, 'error') ?? '')
      ? 'bot_disconnected'
      : 'unavailable'
  const botUserId = slackString(auth.data, 'user_id')
  if (!slackString(auth.data, 'bot_id') || !botUserId || auth.data.team_id !== asker.tenantId)
    return 'not_confirmed'
  if (!slackOk(read.data)) {
    const error = slackString(read.data, 'error') ?? ''
    if (error === 'missing_scope') return 'missing_scope'
    return UNREADABLE.has(error) ? 'not_confirmed' : 'unavailable'
  }
  /** A thread read also returns the parent, so the message is matched by its own timestamp. */
  const message = slackArray(read.data, 'messages')?.find(
    (entry) => isRecordLike(entry) && entry.ts === ask.messageTs
  )
  if (!isRecordLike(message)) return 'not_confirmed'
  const text = slackString(message, 'text')
  if (
    message.user !== asker.subjectId ||
    message.bot_id ||
    message.app_id ||
    message.edited ||
    text === undefined ||
    sha256Hex(text) !== ask.textHash
  )
    return 'not_confirmed'
  return ask.channelId.startsWith('D') || text.includes(`<@${botUserId}>`)
    ? 'confirmed'
    : 'not_a_direct_ask'
}
