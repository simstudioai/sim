import type { webhook } from '@sim/db/schema'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { getRedisClient } from '@/lib/core/config/redis'
import { getProviderHandler } from '@/lib/webhooks/providers'

/** How long after a redeploy events signed by the replaced registration are still accepted. */
const REPLACED_REGISTRATION_GRACE_MS = 5 * 60 * 1000
const EVENT_CLAIM_MS = 2 * REPLACED_REGISTRATION_GRACE_MS

/**
 * The registration a redeploy replaced, kept on the live row under
 * `providerConfig.previousSubscription`, where the column seals its secrets. It has no `provider`,
 * which marks an older kind of entry whose external subscription cleanup must still delete.
 *
 * It lives on the row that replaced it so that undeploying, deleting the trigger or archiving the
 * workflow ends it with that row. `generation` ties it to the redeploy that wrote it: any later
 * deploy, including one that keeps the row, ends it.
 */
export interface ReplacedRegistration {
  webhookId: string
  generation: number
  replacedAt: number
  providerConfig: Record<string, string>
}

type LiveWebhook = Pick<
  typeof webhook.$inferSelect,
  'workflowId' | 'blockId' | 'provider' | 'providerConfig' | 'registrationGeneration'
>

function readReplacedRegistration(
  live: LiveWebhook,
  maxAgeMs: number
): ReplacedRegistration | null {
  const { webhookId, generation, replacedAt, providerConfig } = toRecord(
    toRecord(live.providerConfig).previousSubscription
  )
  if (
    typeof webhookId !== 'string' ||
    typeof generation !== 'number' ||
    typeof replacedAt !== 'number' ||
    !isRecordLike(providerConfig) ||
    generation !== live.registrationGeneration ||
    Date.now() - replacedAt >= maxAgeMs
  ) {
    return null
  }
  return {
    webhookId,
    generation,
    replacedAt,
    providerConfig: providerConfig as Record<string, string>,
  }
}

function getHandoverEventId(provider: string | null, body: unknown): string | null {
  return (provider && getProviderHandler(provider).subscriptionHandover?.getEventId(body)) || null
}

/** The replaced registration that may still have sent `body`, or null when none can have. */
export function findReplacedRegistration(
  live: LiveWebhook,
  body: unknown
): ReplacedRegistration | null {
  const replaced = readReplacedRegistration(live, REPLACED_REGISTRATION_GRACE_MS)
  return replaced && getHandoverEventId(live.provider, body) ? replaced : null
}

/**
 * The key under which to claim the event in `body`, because the replaced registration and the live
 * one can each send it. It names the trigger, not the registration, so it holds across several
 * redeploys. Claimed for longer than the replaced registration is accepted, so a copy arriving as
 * that ends is still recognised.
 */
export function getEventClaimKey(live: LiveWebhook, body: unknown): string | null {
  if (!readReplacedRegistration(live, EVENT_CLAIM_MS)) return null
  const eventId = getHandoverEventId(live.provider, body)
  return eventId && `${live.workflowId}:${live.blockId}:${live.provider}:${eventId}`
}

const CLAIM_EVENT_SCRIPT = `
local owner = redis.call('GET', KEYS[1])
if owner then return owner end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return ARGV[1]
`

/**
 * Whether the registration `webhookId` may run the event: false only when another registration
 * claimed it first. A registration never refuses its own events, so two that look alike both run.
 */
export async function claimEvent(key: string, webhookId: string): Promise<boolean> {
  const owner = await getRedisClient().eval(
    CLAIM_EVENT_SCRIPT,
    1,
    `webhook-event-claim:${key}`,
    webhookId,
    EVENT_CLAIM_MS
  )
  return owner === webhookId
}
