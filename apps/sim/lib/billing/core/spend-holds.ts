import type { BillingEntity } from '@/lib/billing/core/usage-log'
import { getRedisClient } from '@/lib/core/config/redis'

/**
 * Spend a capped payer has under way that its ledger does not hold yet. A workflow run's model
 * cost reaches the ledger only with the run's log, so without holds every concurrent run of one
 * payer passes the limit check against the same stale total. Each run holds its unrecorded spend
 * plus its next call's worst case; its log releases the hold, and one never released (a crashed
 * run) expires {@link SPEND_HOLD_TTL_MS} after its last renewal.
 */

const SPEND_HOLDS_KEY_PREFIX = 'billing:spend-holds:'

/** How long a hold outlives its last renewal when its spender never releases it. */
const SPEND_HOLD_TTL_MS = 60 * 60 * 1000

/**
 * Prunes expired holds, then grants the hold unless the payer's other holds plus this one exceed
 * the headroom. A lone holder is always granted. Each hash field is a holder id whose value is
 * `<amount>|<expiresAtMs>`.
 *
 * KEYS[1] the payer's holds; ARGV: now, holder id, amount, headroom, TTL ms.
 */
const RESERVE_SCRIPT = `
local now = tonumber(ARGV[1])
local others = 0
local entries = redis.call('HGETALL', KEYS[1])
for i = 1, #entries, 2 do
  local amount, expiresAt = string.match(entries[i + 1], '^([^|]+)|(.+)$')
  if not expiresAt or tonumber(expiresAt) <= now then
    redis.call('HDEL', KEYS[1], entries[i])
  elseif entries[i] ~= ARGV[2] then
    others = others + tonumber(amount)
  end
end
if others > 0 and others + tonumber(ARGV[3]) > tonumber(ARGV[4]) then
  return 0
end
redis.call('HSET', KEYS[1], ARGV[2], ARGV[3] .. '|' .. (now + tonumber(ARGV[5])))
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`

function spendHoldsKey(payer: BillingEntity): string {
  return `${SPEND_HOLDS_KEY_PREFIX}${payer.type}:${payer.id}`
}

export interface SpendHoldRequest {
  /** The spender: one per run, so each renewal replaces its earlier hold. */
  holderId: string
  /** Everything the spender may have cost once its next call settles, in dollars. */
  amount: number
}

/**
 * Holds `amount` for the spender unless the payer's other holds plus it exceed `headroom` (the
 * payer's limit less its recorded usage).
 *
 * @returns whether the hold was granted
 */
export async function reserveSpendHold(
  payer: BillingEntity,
  request: SpendHoldRequest,
  headroom: number
): Promise<boolean> {
  const granted = await getRedisClient().eval(
    RESERVE_SCRIPT,
    1,
    spendHoldsKey(payer),
    Date.now(),
    request.holderId,
    request.amount,
    headroom,
    SPEND_HOLD_TTL_MS
  )
  return granted === 1
}

/** Releases a spender's hold once its spend is in the payer's ledger. */
export async function releaseSpendHold(payer: BillingEntity, holderId: string): Promise<void> {
  await getRedisClient().hdel(spendHoldsKey(payer), holderId)
}
