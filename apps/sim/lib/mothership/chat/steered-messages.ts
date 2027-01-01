import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { toRecordOrNull } from '@sim/utils/object'
import { getRedisClient } from '@/lib/core/config/redis'
import { storeAppliedSteer } from '@/lib/mothership/chat/messages-store'

const logger = createLogger('SteeredMessages')

/** Outlives any run a steer could apply to; an unapplied stash only expires. */
const STASH_TTL_SECONDS = 24 * 60 * 60

function stashKey(chatId: string, steeringId: string): string {
  return `mothership:steer:${chatId}:${steeringId}`
}

/**
 * Holds a steer's text until its run applies it. The worker's `steering_applied` frame names only
 * the steeringId, so the stream that persists the turn reads the text from here. The first stash
 * wins, as the worker keeps the first input under a steeringId: a retry cannot change what is shown.
 */
export async function stashSteer(params: {
  chatId: string
  streamId: string
  steeringId: string
  content: string
}): Promise<void> {
  const { chatId, streamId, steeringId, content } = params
  await getRedisClient().set(
    stashKey(chatId, steeringId),
    JSON.stringify({ streamId, content, timestamp: new Date().toISOString() }),
    'EX',
    STASH_TTL_SECONDS,
    'NX'
  )
}

/**
 * Stores a steer the run `streamId` applied, on that run's own `steering_applied` frame, so an
 * input a run never applied is never in the transcript. Where it goes, and when it is skipped, is
 * `storeAppliedSteer`'s; a replayed frame stores nothing new.
 */
export async function persistAppliedSteer(params: {
  chatId: string
  streamId: string
  steeringId: string
}): Promise<boolean> {
  const { chatId, streamId, steeringId } = params
  const raw = await getRedisClient().get(stashKey(chatId, steeringId))
  const stash = toRecordOrNull(raw ? JSON.parse(raw) : null)
  const content = toStringOrNull(stash?.content)
  const timestamp = toStringOrNull(stash?.timestamp)
  if (!stash || stash.streamId !== streamId || content === null || timestamp === null) {
    logger.warn('Applied steer has no stashed text for its run', { chatId, streamId, steeringId })
    return false
  }
  const stored = await storeAppliedSteer(chatId, streamId, {
    id: steeringId,
    role: 'user',
    content,
    timestamp,
  })
  if (!stored) logger.info('Applied steer not stored', { chatId, streamId, steeringId })
  return stored
}
