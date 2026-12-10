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
 * Counts every release, so a reservation can tell that a release (and the ledger write before it)
 * happened after its caller read the ledger. A hash field no holder id can take.
 */
const EPOCH_FIELD = '~epoch'

/**
 * Prunes expired holds, then grants the hold unless the payer's other holds plus this one exceed
 * the headroom. A lone holder is always granted. Refuses as stale when a hold was released since
 * the caller read the epoch, since its headroom then predates that release's ledger write. Each
 * holder's value is `<amount>|<expiresAtMs>`.
 *
 * KEYS[1] the payer's holds; ARGV: now, holder id, amount, headroom, TTL ms, expected epoch.
 */
const RESERVE_SCRIPT = `
if (redis.call('HGET', KEYS[1], '${EPOCH_FIELD}') or '0') ~= ARGV[6] then
  return -1
end
local now = tonumber(ARGV[1])
local others = 0
local entries = redis.call('HGETALL', KEYS[1])
for i = 1, #entries, 2 do
  if entries[i] ~= '${EPOCH_FIELD}' then
    local amount, expiresAt = string.match(entries[i + 1], '^([^|]+)|(.+)$')
    if not expiresAt or tonumber(expiresAt) <= now then
      redis.call('HDEL', KEYS[1], entries[i])
    elseif entries[i] ~= ARGV[2] then
      others = others + tonumber(amount)
    end
  end
end
if others > 0 and others + tonumber(ARGV[3]) > tonumber(ARGV[4]) then
  return 0
end
redis.call('HSET', KEYS[1], ARGV[2], ARGV[3] .. '|' .. (now + tonumber(ARGV[5])))
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`

/** Lowers a live hold to ARGV[3]; a released or expired hold stays gone. */
const LOWER_SCRIPT = `
if redis.call('HEXISTS', KEYS[1], ARGV[2]) == 1 then
  redis.call('HSET', KEYS[1], ARGV[2], ARGV[3] .. '|' .. (tonumber(ARGV[1]) + tonumber(ARGV[4])))
  redis.call('PEXPIRE', KEYS[1], ARGV[4])
end
return 1
`

function spendHoldsKey(payer: BillingEntity): string {
  return `${SPEND_HOLDS_KEY_PREFIX}${payer.type}:${payer.id}`
}

export interface SpendHoldRequest {
  /** The spender: one per run, so each renewal replaces its earlier hold. */
  holderId: string
  /** Everything the spender may have cost once its in-flight calls settle, in dollars. */
  amount: number
}

/** The payer's release count, read before the ledger read a reservation's headroom comes from. */
export async function readSpendHoldEpoch(payer: BillingEntity): Promise<string> {
  return (await getRedisClient().hget(spendHoldsKey(payer), EPOCH_FIELD)) ?? '0'
}

/**
 * Holds `amount` for the spender unless the payer's other holds plus it exceed `headroom` (the
 * payer's limit less the recorded usage read after `epoch`). `stale` means a hold was released
 * since, so the headroom must be read again.
 */
export async function reserveSpendHold(
  payer: BillingEntity,
  request: SpendHoldRequest,
  headroom: number,
  epoch: string
): Promise<'granted' | 'refused' | 'stale'> {
  const result = await getRedisClient().eval(
    RESERVE_SCRIPT,
    1,
    spendHoldsKey(payer),
    Date.now(),
    request.holderId,
    request.amount,
    headroom,
    SPEND_HOLD_TTL_MS,
    epoch
  )
  return result === 1 ? 'granted' : result === 0 ? 'refused' : 'stale'
}

/** Lowers a spender's hold to `amount` when a call it held for ended without spending. */
export async function lowerSpendHold(
  payer: BillingEntity,
  request: SpendHoldRequest
): Promise<void> {
  await getRedisClient().eval(
    LOWER_SCRIPT,
    1,
    spendHoldsKey(payer),
    Date.now(),
    request.holderId,
    request.amount,
    SPEND_HOLD_TTL_MS
  )
}

/** Releases a spender's hold once its spend is in the payer's ledger. */
export async function releaseSpendHold(payer: BillingEntity, holderId: string): Promise<void> {
  const key = spendHoldsKey(payer)
  await getRedisClient()
    .multi()
    .hdel(key, holderId)
    .hincrby(key, EPOCH_FIELD, 1)
    .pexpire(key, SPEND_HOLD_TTL_MS)
    .exec()
}
