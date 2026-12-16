import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { getBillingConcurrencyLimit } from '@/lib/billing/concurrency-limits'
import { BASE_EXECUTION_CHARGE } from '@/lib/billing/constants'
import type {
  AttributedUsageLimitsResult,
  BillingAttributionSnapshot,
} from '@/lib/billing/core/attribution'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import {
  ADMISSION_ERROR_DESCRIPTOR,
  type ReservationDenialReason,
} from '@/lib/core/admission/transient-failure'
import { isBillingEnabled, isHosted } from '@/lib/core/config/env-flags'
import { describeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { isRetryableInfrastructureError } from '@/lib/core/errors/retryable-infrastructure'
import { getExecutionReservationTtlMs } from '@/lib/core/execution-limits'

const logger = createLogger('UsageReservation')

/**
 * Maximum number of simultaneously in-flight (admitted but not-yet-costed)
 * executions a single billing entity may hold at once.
 *
 * The usage-cap admission gate reads already-recorded cost, but cost is only
 * written when an execution finishes. Without a reservation, N parallel
 * executions all read the same pre-burst usage, all pass the cap, and all run —
 * collectively spending far past the cap before any cost lands in the ledger
 * (free-tier abuse / hard-cap defeat). Bounding the number of in-flight
 * executions per billing entity bounds the worst-case overshoot to roughly this
 * many executions' worth of spend.
 */
/**
 * The guaranteed $0.005 base charge reserved per active execution. This is not
 * an estimate of final model or tool spend; it only closes the concurrent race
 * around the minimum charge that every execution is guaranteed to incur.
 */
const RESERVED_BASE_EXECUTION_CHARGE = BASE_EXECUTION_CHARGE

/**
 * Identifiers are bounded before becoming Redis keys or pointer data. The
 * configured payer ceiling bounds owner, pointer, member, and sorted-set
 * cardinality; the hosted Enterprise default is 1,000 and a subscription
 * metadata override can intentionally replace it. Each generated key is below
 * 450 bytes and each pointer below 512 bytes. Absolute TTLs bound crash
 * remnants; pause paths explicitly release them.
 */
const MAX_IDENTIFIER_LENGTH = 128
const MAX_POINTER_BYTES = 512
const POINTER_VERSION = 1
const POINTER_KEY_PREFIX = 'usage:reservation:'
const PAYER_KEY_PREFIX = 'usage:inflight:'
const OWNER_KEY_PREFIX = 'usage:owner:'

const RESERVE_CREATED = 1
const RESERVE_PAYER_CONCURRENCY_FULL = 2
const RESERVE_PAYER_HEADROOM_FULL = 3
const RESERVE_CONSTRAINT_HEADROOM_FULL = 4
const RESERVE_DUPLICATE = 5

/**
 * Atomically prunes expired entries, checks the payer ceiling and the optional
 * secondary constraint's base-charge headroom (KEYS[3]: the actor's member cap
 * or the workspace's credit budget), then inserts both constraints. All declared keys
 * share the payer hash tag, so Redis Cluster executes the script in one slot.
 *
 * The script performs only constant-size scalar work plus sorted-set operations
 * over at most the configured `maxConcurrency` entries. No Lua collection
 * grows with traffic. Base-charge slots have no floor: zero remaining
 * guaranteed-minimum charges is a headroom rejection, which
 * `reserveExecutionSlot` reports as the limit being reached, while duplicate
 * reservation ids remain idempotent.
 */
const RESERVE_SCRIPT = `
local now = tonumber(ARGV[1])
local expiryScore = tonumber(ARGV[2])
local maxConcurrency = tonumber(ARGV[3])
local payerBaseChargeSlots = tonumber(ARGV[4])
local expiryAt = tonumber(ARGV[7])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if KEYS[3] then
  redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', now)
end
local owner = redis.call('GET', KEYS[2])
if owner then
  if owner ~= ARGV[6] then
    return -1
  end
  local payerReservation = redis.call('ZSCORE', KEYS[1], ARGV[5])
  local memberReservation = true
  if KEYS[3] then
    memberReservation = redis.call('ZSCORE', KEYS[3], ARGV[5])
  end
  if payerReservation and memberReservation then
    redis.call('ZADD', KEYS[1], expiryScore, ARGV[5])
    redis.call('PEXPIREAT', KEYS[1], expiryAt)
    if KEYS[3] then
      redis.call('ZADD', KEYS[3], expiryScore, ARGV[5])
      redis.call('PEXPIREAT', KEYS[3], expiryAt)
    end
    redis.call('PEXPIREAT', KEYS[2], expiryAt)
    return ${RESERVE_DUPLICATE}
  end
  redis.call('ZREM', KEYS[1], ARGV[5])
  if KEYS[3] then
    redis.call('ZREM', KEYS[3], ARGV[5])
  end
  redis.call('DEL', KEYS[2])
end

if payerBaseChargeSlots > maxConcurrency then payerBaseChargeSlots = maxConcurrency end
local payerCount = redis.call('ZCARD', KEYS[1])
if payerCount >= maxConcurrency then
  return ${RESERVE_PAYER_CONCURRENCY_FULL}
end
if payerCount >= payerBaseChargeSlots then
  return ${RESERVE_PAYER_HEADROOM_FULL}
end

if KEYS[3] then
  local memberBaseChargeSlots = tonumber(ARGV[8])
  if memberBaseChargeSlots > maxConcurrency then memberBaseChargeSlots = maxConcurrency end
  if redis.call('ZCARD', KEYS[3]) >= memberBaseChargeSlots then
    return ${RESERVE_CONSTRAINT_HEADROOM_FULL}
  end
end

redis.call('ZADD', KEYS[1], expiryScore, ARGV[5])
redis.call('PEXPIREAT', KEYS[1], expiryAt)
if KEYS[3] then
  redis.call('ZADD', KEYS[3], expiryScore, ARGV[5])
  redis.call('PEXPIREAT', KEYS[3], expiryAt)
end
redis.call('SET', KEYS[2], ARGV[6], 'PXAT', expiryAt)
return ${RESERVE_CREATED}
`

/**
 * Registers the execution-to-payer pointer in its own hash slot. This separate
 * one-key script is cluster-safe and distinguishes an idempotent duplicate from
 * an execution-id collision.
 */
const REGISTER_POINTER_SCRIPT = `
local existing = redis.call('GET', KEYS[1])
if not existing then
  redis.call('SET', KEYS[1], ARGV[1], 'PXAT', ARGV[2])
  return 1
end
if existing == ARGV[1] then
  redis.call('PEXPIREAT', KEYS[1], ARGV[2])
  return 2
end
return 0
`

/** Refreshes one proven local reservation without changing admission counts. */
const REFRESH_LOCAL_SCRIPT = `
local owner = redis.call('GET', KEYS[2])
if not owner or owner ~= ARGV[2] then
  return 0
end
if not redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  return 0
end
if KEYS[3] and not redis.call('ZSCORE', KEYS[3], ARGV[1]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
redis.call('PEXPIREAT', KEYS[1], ARGV[3])
if KEYS[3] then
  redis.call('ZADD', KEYS[3], ARGV[3], ARGV[1])
  redis.call('PEXPIREAT', KEYS[3], ARGV[3])
end
redis.call('PEXPIREAT', KEYS[2], ARGV[3])
return 1
`

/** Refreshes the cross-slot pointer only while it still owns this reservation. */
const REFRESH_POINTER_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return 0
end
redis.call('PEXPIREAT', KEYS[1], ARGV[2])
return 1
`

/**
 * Removes every payer-slot constraint under one atomic owner check. It is used
 * for both rollback and terminal release; repeated calls return zero without
 * removing another owner's data.
 */
const RELEASE_LOCAL_SCRIPT = `
local owner = redis.call('GET', KEYS[2])
if not owner then
  return 0
end
if owner ~= ARGV[2] then
  return -1
end
redis.call('ZREM', KEYS[1], ARGV[1])
if KEYS[3] then
  redis.call('ZREM', KEYS[3], ARGV[1])
end
redis.call('DEL', KEYS[2])
return 1
`

/**
 * Deletes a pointer only when it still identifies the released reservation.
 */
const DELETE_POINTER_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

/**
 * The actor's secondary limit, held in KEYS[3] alongside the payer pool: their member cap, or,
 * in a workspace with a credit budget, that budget (SIM-1156). The two never apply together, so
 * a reservation holds at most one.
 */
export type SecondaryReservationConstraint =
  | {
      kind: 'member'
      organizationId: string
      actorUserId: string
      currentUsage: number
      limit: number
    }
  | {
      kind: 'workspace'
      organizationId: string
      workspaceId: string
      currentUsage: number
      limit: number
    }

/**
 * The secondary constraint an attributed usage check found for the actor: the workspace budget
 * when one applied, else a member cap that is set; none outside an organization or without a cap.
 */
export function secondaryReservationConstraint(
  attribution: Pick<BillingAttributionSnapshot, 'organizationId' | 'workspaceId' | 'actorUserId'>,
  usage: Pick<AttributedUsageLimitsResult, 'memberUsage' | 'workspaceUsage'>
): SecondaryReservationConstraint | undefined {
  const { organizationId, workspaceId } = attribution
  if (!organizationId) return undefined
  if (usage.workspaceUsage && workspaceId) {
    return { kind: 'workspace', organizationId, workspaceId, ...usage.workspaceUsage }
  }
  const memberLimit = usage.memberUsage?.limit
  if (usage.memberUsage && memberLimit !== null && memberLimit !== undefined) {
    return {
      kind: 'member',
      organizationId,
      actorUserId: attribution.actorUserId,
      currentUsage: usage.memberUsage.currentUsage,
      limit: memberLimit,
    }
  }
  return undefined
}

type DescriptorConstraint =
  | { kind: 'member'; organizationId: string; actorUserId: string }
  | { kind: 'workspace'; workspaceId: string }

/**
 * A reservation's pointer. A member constraint is serialized in the `member` field every version
 * reads; a workspace constraint as `constraint`, which a pod predating it ignores, releasing only
 * the payer slot and leaving the workspace entry to its absolute expiry.
 */
interface ReservationDescriptor {
  version: typeof POINTER_VERSION
  entityKey: string
  constraint?: DescriptorConstraint
}

interface LocalReservationKeys {
  payerKey: string
  ownerKey: string
  constraintKey?: string
}

export class UsageReservationUnavailableError extends Error {
  readonly code = ADMISSION_ERROR_DESCRIPTOR.RESERVATION_INFRASTRUCTURE.code
  readonly statusCode = ADMISSION_ERROR_DESCRIPTOR.RESERVATION_INFRASTRUCTURE.statusCode
  readonly retryable = ADMISSION_ERROR_DESCRIPTOR.RESERVATION_INFRASTRUCTURE.retryable
  readonly retryAfterSeconds =
    ADMISSION_ERROR_DESCRIPTOR.RESERVATION_INFRASTRUCTURE.retryAfterSeconds

  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'UsageReservationUnavailableError'
    this.cause = cause
  }
}

/**
 * Stable reservation key for the already-resolved workspace payer.
 */
function resolveBillingEntityKey(billingEntity: BillingEntity): string {
  const id = requireBoundedIdentifier(billingEntity.id, 'billing entity')
  return `${billingEntity.type === 'organization' ? 'org' : 'user'}:${id}`
}

function requireBoundedIdentifier(value: string, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    Buffer.byteLength(value, 'utf8') > MAX_IDENTIFIER_LENGTH ||
    !/^[A-Za-z0-9._:-]+$/.test(value)
  ) {
    throw new UsageReservationUnavailableError(`Invalid ${label} for usage reservation`)
  }
  return value
}

function requireUsageNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new UsageReservationUnavailableError(`Invalid ${label} for usage reservation`)
  }
  return value
}

function buildDescriptor(
  entityKey: string,
  constraint: SecondaryReservationConstraint | undefined
): ReservationDescriptor {
  if (!constraint) return { version: POINTER_VERSION, entityKey }
  return {
    version: POINTER_VERSION,
    entityKey,
    constraint:
      constraint.kind === 'member'
        ? {
            kind: 'member',
            organizationId: requireBoundedIdentifier(
              constraint.organizationId,
              'member organization'
            ),
            actorUserId: requireBoundedIdentifier(constraint.actorUserId, 'member actor'),
          }
        : {
            kind: 'workspace',
            workspaceId: requireBoundedIdentifier(constraint.workspaceId, 'budget workspace'),
          },
  }
}

function serializeDescriptor(descriptor: ReservationDescriptor): string {
  const { constraint, ...rest } = descriptor
  const wire =
    constraint?.kind === 'member'
      ? {
          ...rest,
          member: {
            organizationId: constraint.organizationId,
            actorUserId: constraint.actorUserId,
          },
        }
      : constraint
        ? { ...rest, constraint }
        : rest
  const serialized = JSON.stringify(wire)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_POINTER_BYTES) {
    throw new UsageReservationUnavailableError('Usage reservation pointer exceeds size limit')
  }
  return serialized
}

function parseDescriptor(value: string): ReservationDescriptor | null {
  if (Buffer.byteLength(value, 'utf8') > MAX_POINTER_BYTES) return null
  try {
    const parsed = JSON.parse(value)
    const entityKey =
      isRecordLike(parsed) && typeof parsed.entityKey === 'string' ? parsed.entityKey : null
    const entityMatch =
      typeof entityKey === 'string' ? entityKey.match(/^(org|user):([A-Za-z0-9._:-]+)$/) : null
    const entityId = entityMatch?.[2]
    if (
      !isRecordLike(parsed) ||
      parsed.version !== POINTER_VERSION ||
      typeof entityKey !== 'string' ||
      typeof entityId !== 'string' ||
      Buffer.byteLength(entityId, 'utf8') > MAX_IDENTIFIER_LENGTH
    ) {
      return null
    }
    if (parsed.member !== undefined && parsed.constraint !== undefined) return null
    if (parsed.constraint !== undefined) {
      if (
        !isRecordLike(parsed.constraint) ||
        parsed.constraint.kind !== 'workspace' ||
        typeof parsed.constraint.workspaceId !== 'string' ||
        entityMatch?.[1] !== 'org'
      ) {
        return null
      }
      return {
        version: POINTER_VERSION,
        entityKey,
        constraint: {
          kind: 'workspace',
          workspaceId: requireBoundedIdentifier(parsed.constraint.workspaceId, 'budget workspace'),
        },
      }
    }
    if (parsed.member === undefined) {
      return { version: POINTER_VERSION, entityKey }
    }
    if (
      !isRecordLike(parsed.member) ||
      typeof parsed.member.organizationId !== 'string' ||
      typeof parsed.member.actorUserId !== 'string'
    ) {
      return null
    }
    const organizationId = requireBoundedIdentifier(
      parsed.member.organizationId,
      'member organization'
    )
    const actorUserId = requireBoundedIdentifier(parsed.member.actorUserId, 'member actor')
    if (parsed.entityKey !== `org:${organizationId}`) return null
    return {
      version: POINTER_VERSION,
      entityKey,
      constraint: { kind: 'member', organizationId, actorUserId },
    }
  } catch {
    return null
  }
}

function buildLocalKeys(
  descriptor: ReservationDescriptor,
  reservationId: string
): LocalReservationKeys {
  const tag = `{${descriptor.entityKey}}`
  const { constraint } = descriptor
  return {
    payerKey: `${PAYER_KEY_PREFIX}${tag}:payer`,
    ownerKey: `${OWNER_KEY_PREFIX}${tag}:${reservationId}`,
    ...(constraint?.kind === 'member'
      ? {
          constraintKey: `${PAYER_KEY_PREFIX}${tag}:member:${constraint.organizationId}:${constraint.actorUserId}`,
        }
      : constraint?.kind === 'workspace'
        ? { constraintKey: `${PAYER_KEY_PREFIX}${tag}:workspace:${constraint.workspaceId}` }
        : {}),
  }
}

function localKeyArguments(keys: LocalReservationKeys): string[] {
  return keys.constraintKey
    ? [keys.payerKey, keys.ownerKey, keys.constraintKey]
    : [keys.payerKey, keys.ownerKey]
}

async function rollbackCreatedReservation(params: {
  redis: ReturnType<typeof getRedisClient>
  keys: LocalReservationKeys
  reservationId: string
  descriptorValue: string
}): Promise<boolean> {
  try {
    const keyArgs = localKeyArguments(params.keys)
    const result = await params.redis.eval(
      RELEASE_LOCAL_SCRIPT,
      keyArgs.length,
      ...keyArgs,
      params.reservationId,
      params.descriptorValue
    )
    return result === 0 || result === 1
  } catch (error) {
    logger.error('Unable to prove usage reservation rollback', {
      reservationId: params.reservationId,
      error: toError(error).message,
    })
    return false
  }
}

interface ReserveExecutionSlotBaseParams {
  billingEntity: BillingEntity
  plan: string | null | undefined
  /** Optional positive Enterprise subscription metadata override. */
  enterpriseConcurrencyLimit?: number | null
  /** Absolute Unix-millisecond expiry for this attempt, including cleanup grace. */
  expiresAt?: number
  /** Recorded usage for the billing entity at admission time (dollars). */
  currentUsage: number
  /** The entity's usage cap (dollars). */
  limit: number
  /** The actor's member cap or workspace budget captured by the attributed usage check. */
  constraint?: SecondaryReservationConstraint
}

export type ReserveExecutionSlotParams = ReserveExecutionSlotBaseParams &
  (
    | {
        /** Unique identity for this initial run or durable resume-queue attempt. */
        reservationId: string
        executionId?: never
      }
    | {
        /** Legacy initial-execution call sites use the execution id as reservation identity. */
        executionId: string
        reservationId?: never
      }
  )

export type ReserveExecutionSlotResult =
  | { reserved: true; created: boolean }
  | {
      reserved: false
      reason: ReservationDenialReason
    }

/**
 * Records connection state and classifies transient Redis refresh failures.
 *
 * These three functions are the first Redis calls a queued workflow makes, so
 * when the connection is not usable they are where it surfaces — as an
 * `Error: Command timed out` carrying no app frame and no indication of which
 * of several very different causes applied. Pairing the failure with
 * `describeRedisConnection()` is what makes the next occurrence self-diagnosing
 * instead of another inference from timing alone.
 */
async function withReservationDiagnostics<T>(
  operation: string,
  reservationId: string,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    logger.error('Usage reservation Redis operation failed', {
      operation,
      reservationId,
      error: toError(error).message,
      redis: describeRedisConnection(),
    })
    /** ioredis commandTimeout rejects with an uncoded Error; match it only at the Redis boundary. */
    if (
      isRetryableInfrastructureError(error) ||
      (error instanceof Error && error.name === 'Error' && error.message === 'Command timed out')
    ) {
      throw new UsageReservationUnavailableError(
        'Usage reservation refresh is temporarily unavailable. Please retry.',
        error
      )
    }
    throw error
  }
}

/**
 * Atomic admission reservation that closes the usage-cap check-then-use race.
 *
 * Billing-disabled and self-hosted deployments are no-ops. Hosted deployments
 * require Redis and fail closed when reservation or pointer ownership cannot be
 * proven. A newly-created local reservation is rolled back if pointer
 * registration fails; TTL is only the bounded crash fallback.
 */
export async function reserveExecutionSlot(
  params: ReserveExecutionSlotParams
): Promise<ReserveExecutionSlotResult> {
  if (!isHosted || !isBillingEnabled) {
    return { reserved: true, created: false }
  }

  const redis = getRedisClient()

  const { billingEntity, plan, constraint } = params
  const reservationId = requireBoundedIdentifier(
    params.reservationId ?? params.executionId,
    'reservation id'
  )
  const entityKey = resolveBillingEntityKey(billingEntity)
  if (
    constraint &&
    (billingEntity.type !== 'organization' || constraint.organizationId !== billingEntity.id)
  ) {
    throw new UsageReservationUnavailableError(
      'Secondary usage reservation does not match its organization payer'
    )
  }
  const descriptor = buildDescriptor(entityKey, constraint)
  const descriptorValue = serializeDescriptor(descriptor)
  const keys = buildLocalKeys(descriptor, reservationId)
  const keyArgs = localKeyArguments(keys)
  const pointerKey = `${POINTER_KEY_PREFIX}${reservationId}`
  const maxConcurrency = getBillingConcurrencyLimit(plan, params.enterpriseConcurrencyLimit)
  const currentUsage = requireUsageNumber(params.currentUsage, 'payer current usage')
  const limit = requireUsageNumber(params.limit, 'payer limit')
  const payerHeadroom = Math.max(0, limit - currentUsage)
  const payerBaseChargeSlots = Math.floor(payerHeadroom / RESERVED_BASE_EXECUTION_CHARGE)
  const constraintBaseChargeSlots = constraint
    ? Math.floor(
        Math.max(
          0,
          requireUsageNumber(constraint.limit, `${constraint.kind} limit`) -
            requireUsageNumber(constraint.currentUsage, `${constraint.kind} current usage`)
        ) / RESERVED_BASE_EXECUTION_CHARGE
      )
    : -1
  const ttlMs = getExecutionReservationTtlMs()
  const now = Date.now()
  const fallbackExpiry = now + ttlMs
  const expiryScore =
    params.expiresAt !== undefined &&
    Number.isSafeInteger(params.expiresAt) &&
    params.expiresAt > now
      ? Math.min(params.expiresAt, fallbackExpiry)
      : fallbackExpiry
  let localResult: unknown

  try {
    localResult = await redis.eval(
      RESERVE_SCRIPT,
      keyArgs.length,
      ...keyArgs,
      now.toString(),
      expiryScore.toString(),
      maxConcurrency.toString(),
      payerBaseChargeSlots.toString(),
      reservationId,
      descriptorValue,
      expiryScore.toString(),
      constraintBaseChargeSlots.toString()
    )
  } catch (error) {
    logger.error('Atomic usage reservation result unavailable — failing closed', {
      error: toError(error).message,
      entityKey,
      reservationId,
      redis: describeRedisConnection(),
    })
    throw new UsageReservationUnavailableError(
      'Usage admission is temporarily unavailable. Please retry.',
      error
    )
  }

  if (localResult === RESERVE_PAYER_CONCURRENCY_FULL) {
    return { reserved: false, reason: 'payer_concurrency' }
  }
  if (localResult === RESERVE_PAYER_HEADROOM_FULL) {
    return {
      reserved: false,
      reason: payerBaseChargeSlots === 0 ? 'payer_limit_reached' : 'payer_headroom',
    }
  }
  if (localResult === RESERVE_CONSTRAINT_HEADROOM_FULL) {
    const limitReached = constraintBaseChargeSlots === 0
    return {
      reserved: false,
      reason:
        constraint?.kind === 'workspace'
          ? limitReached
            ? 'workspace_limit_reached'
            : 'workspace_headroom'
          : limitReached
            ? 'member_limit_reached'
            : 'member_headroom',
    }
  }
  if (localResult !== RESERVE_CREATED && localResult !== RESERVE_DUPLICATE) {
    throw new UsageReservationUnavailableError(
      'Usage admission ownership could not be established. Please retry.'
    )
  }

  try {
    const pointerResult = await redis.eval(
      REGISTER_POINTER_SCRIPT,
      1,
      pointerKey,
      descriptorValue,
      expiryScore.toString()
    )
    if (pointerResult === 1 || pointerResult === 2) {
      return { reserved: true, created: localResult === RESERVE_CREATED }
    }
    throw new UsageReservationUnavailableError(
      'Reservation id is already reserved by a different payer'
    )
  } catch (error) {
    let pointerState: 'matching' | 'absent' | 'conflicting' | 'unknown' = 'unknown'
    try {
      const pointerValue = await redis.get(pointerKey)
      pointerState =
        pointerValue === descriptorValue
          ? 'matching'
          : pointerValue === null
            ? 'absent'
            : 'conflicting'
    } catch (pointerReadError) {
      logger.error('Unable to verify usage reservation pointer after write failure', {
        entityKey,
        reservationId,
        error: toError(pointerReadError).message,
      })
    }
    if (pointerState === 'matching') {
      logger.warn('Usage reservation pointer response unavailable; ownership verified', {
        entityKey,
        reservationId,
      })
      return { reserved: true, created: localResult === RESERVE_CREATED }
    }
    const rollbackProven =
      localResult === RESERVE_CREATED &&
      (pointerState === 'absent' || pointerState === 'conflicting')
        ? await rollbackCreatedReservation({
            redis,
            keys,
            reservationId,
            descriptorValue,
          })
        : false
    logger.error('Usage reservation pointer registration failed — failing closed', {
      entityKey,
      reservationId,
      rollbackProven,
      pointerState,
      duplicateReservation: localResult === RESERVE_DUPLICATE,
      error: toError(error).message,
    })
    throw new UsageReservationUnavailableError(
      rollbackProven
        ? 'Usage admission is temporarily unavailable. Reservation was rolled back; please retry.'
        : 'Usage admission is temporarily unavailable and ownership could not be proven. Please retry.',
      error
    )
  }
}

/**
 * Moves an admitted reservation's expiry to the active worker attempt deadline.
 * Returns false when the original ownership proof has already expired, allowing
 * the worker to run full admission again rather than execute without a slot.
 */
export async function refreshExecutionSlotExpiry(
  reservationId: string,
  expiresAt: number
): Promise<boolean> {
  if (!isHosted || !isBillingEnabled) return true

  const redis = getRedisClient()

  const now = Date.now()
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
    throw new UsageReservationUnavailableError('Invalid usage reservation refresh expiry')
  }

  const boundedReservationId = requireBoundedIdentifier(reservationId, 'reservation id')
  const pointerKey = `${POINTER_KEY_PREFIX}${boundedReservationId}`
  const descriptorValue = await withReservationDiagnostics(
    'refresh:read-pointer',
    boundedReservationId,
    () => redis.get(pointerKey)
  )
  if (!descriptorValue) return false
  const descriptor = parseDescriptor(descriptorValue)
  if (!descriptor) {
    logger.error('Invalid usage reservation pointer; refusing refresh', { reservationId })
    return false
  }

  const expiryAt = Math.min(expiresAt, now + getExecutionReservationTtlMs())
  const keys = buildLocalKeys(descriptor, boundedReservationId)
  const keyArgs = localKeyArguments(keys)
  const localResult = await withReservationDiagnostics(
    'refresh:extend-local',
    boundedReservationId,
    () =>
      redis.eval(
        REFRESH_LOCAL_SCRIPT,
        keyArgs.length,
        ...keyArgs,
        boundedReservationId,
        descriptorValue,
        expiryAt.toString()
      )
  )
  if (localResult !== 1) return false

  const pointerResult = await withReservationDiagnostics(
    'refresh:extend-pointer',
    boundedReservationId,
    () => redis.eval(REFRESH_POINTER_SCRIPT, 1, pointerKey, descriptorValue, expiryAt.toString())
  )
  if (pointerResult !== 1) {
    throw new UsageReservationUnavailableError(
      'Usage reservation pointer ownership could not be refreshed. Please retry.'
    )
  }
  return true
}

/**
 * Releases payer and secondary constraints atomically and idempotently. The
 * pointer is read and conditionally deleted first so local cleanup cannot leave
 * an orphan pointer outside the payer's concurrency bound. TypeScript then
 * declares every payer-slot key to Lua; no script constructs or accesses an
 * undeclared key. A crash between phases leaves only local constraints, still
 * bounded by the payer ceiling and absolute TTL. Paused executions call this
 * only after their pause snapshot is durable.
 */
export async function releaseExecutionSlot(reservationId: string): Promise<void> {
  if (!isHosted || !isBillingEnabled) {
    return
  }

  const redis = getRedisClient()

  try {
    const boundedReservationId = requireBoundedIdentifier(reservationId, 'reservation id')
    const pointerKey = `${POINTER_KEY_PREFIX}${boundedReservationId}`
    const descriptorValue = await redis.get(pointerKey)
    if (!descriptorValue) return
    const descriptor = parseDescriptor(descriptorValue)
    if (!descriptor) {
      logger.error('Invalid usage reservation pointer; awaiting TTL cleanup', { reservationId })
      return
    }
    try {
      const pointerResult = await redis.eval(DELETE_POINTER_SCRIPT, 1, pointerKey, descriptorValue)
      if (pointerResult !== 1) return
    } catch (pointerError) {
      let pointerDeleted = false
      try {
        pointerDeleted = (await redis.get(pointerKey)) === null
      } catch (pointerReadError) {
        logger.warn('Unable to verify usage reservation pointer deletion', {
          reservationId,
          error: toError(pointerReadError).message,
        })
      }
      if (!pointerDeleted) {
        logger.warn('Usage reservation pointer deletion failed; retaining local constraints', {
          reservationId,
          error: toError(pointerError).message,
        })
        return
      }
    }
    const keys = buildLocalKeys(descriptor, boundedReservationId)
    const keyArgs = localKeyArguments(keys)
    const localResult = await redis.eval(
      RELEASE_LOCAL_SCRIPT,
      keyArgs.length,
      ...keyArgs,
      boundedReservationId,
      descriptorValue
    )
    if (localResult !== 0 && localResult !== 1) {
      logger.error('Usage reservation owner mismatch; awaiting TTL cleanup', { reservationId })
      return
    }
  } catch (error) {
    logger.warn('Failed to release usage reservation', {
      error: toError(error).message,
      reservationId,
    })
  }
}
