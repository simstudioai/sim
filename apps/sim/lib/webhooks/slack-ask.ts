import { sha256Hex } from '@sim/security/hash'
import { toRecord } from '@sim/utils/object'
import type { SlackAsk } from '@/executor/types'

/**
 * Where a delivered Slack event's message can be read back from. Absent for events that are not a
 * message: a reaction, a slash command or a button press leaves nothing to confirm with Slack.
 */
export function readSlackAsk(
  body: unknown,
  credentialId: string | undefined,
  receivedAt: number | undefined
): SlackAsk | undefined {
  const event = toRecord(toRecord(body).event)
  const { type, channel, ts, thread_ts: threadTs, text } = event
  if (!credentialId || receivedAt === undefined) return undefined
  if (type !== 'message' && type !== 'app_mention') return undefined
  if (typeof channel !== 'string' || typeof ts !== 'string' || typeof text !== 'string')
    return undefined
  return {
    credentialId,
    channelId: channel,
    messageTs: ts,
    ...(typeof threadTs === 'string' && threadTs !== ts ? { threadTs } : {}),
    textHash: sha256Hex(text),
    receivedAt,
  }
}
