import { type SQL, sql } from 'drizzle-orm'
import { textArrayLiteral } from '@/lib/db/arrays'
import type { DbTransaction } from '@/lib/db/types'

const LOCK_TAG_PATTERN = /^[a-z][a-z0-9_]*$/

/**
 * Renders a SQLCommenter tag naming the lock's caller family. Every advisory
 * lock shares one normalized statement, so the tag is what lets query insights
 * attribute waits to a caller. It trails the statement because tags must
 * precede any terminating semicolon, and it is interpolated raw, so the name is
 * restricted to a static snake_case identifier.
 */
function lockTag(tag: string): SQL {
  if (!LOCK_TAG_PATTERN.test(tag)) throw new Error(`Invalid advisory lock tag: ${tag}`)
  return sql.raw(`/*lock='${tag}'*/`)
}

/** The transaction-local ceiling {@link capLockTimeout} sets, read by {@link setLockTimeout}. */
const LOCK_TIMEOUT_CAP_SETTING = 'sim.lock_timeout_cap_ms'

/**
 * Sets the transaction's `lock_timeout` to `timeoutMs`, never above a ceiling an outer caller set
 * with {@link capLockTimeout}; `0`, PostgreSQL's "no limit", becomes the ceiling. With no ceiling,
 * exactly `set_config('lock_timeout', …, true)`.
 */
export async function setLockTimeout(tx: DbTransaction, timeoutMs: number): Promise<void> {
  await tx.execute(sql`SELECT set_config(
    'lock_timeout',
    (
      SELECT CASE
        WHEN cap IS NULL THEN ${timeoutMs}::int
        WHEN ${timeoutMs}::int = 0 THEN cap
        ELSE least(${timeoutMs}::int, cap)
      END
      FROM (
        SELECT nullif(current_setting(${LOCK_TIMEOUT_CAP_SETTING}, true), '')::int AS cap
      ) ceiling
    ) || 'ms',
    true
  )`)
}

/**
 * Bounds every lock wait for the rest of the transaction by `timeoutMs`: sets it as
 * `lock_timeout` and as a ceiling that helpers taking their own locks through
 * {@link setLockTimeout} or {@link withLockTimeout} cannot raise. For a transaction that holds a
 * lock others queue on and must not hold it long waiting on anything. Like `SET LOCAL`, it ends
 * with the transaction and is undone by rolling back a savepoint taken before it.
 */
export async function capLockTimeout(tx: DbTransaction, timeoutMs: number): Promise<void> {
  await tx.execute(sql`SELECT set_config(${LOCK_TIMEOUT_CAP_SETTING}, ${String(timeoutMs)}, true)`)
  await setLockTimeout(tx, timeoutMs)
}

/**
 * Bounds lock waits in `acquire` by `timeoutMs` (SQLSTATE 55P03 past it), never above a
 * {@link capLockTimeout} ceiling, then restores the caller's own `lock_timeout` so the bound
 * never reaches the work done under the locks.
 */
export async function withLockTimeout<T>(
  tx: DbTransaction,
  timeoutMs: number,
  acquire: () => Promise<T>
): Promise<T> {
  const [setting] = await tx.execute<{ previous: string }>(
    sql`SELECT current_setting('lock_timeout') AS previous`
  )
  await setLockTimeout(tx, timeoutMs)
  const result = await acquire()
  await tx.execute(sql`SELECT set_config('lock_timeout', ${setting?.previous ?? '0'}, true)`)
  return result
}

/**
 * Blocks until the transaction-scoped advisory lock for `key` is held. The lock
 * releases on commit or rollback. It takes a transaction, never the pool: on a
 * pooled connection the statement autocommits, releasing the lock before the
 * caller's work runs.
 */
export async function acquireAdvisoryXactLock(
  tx: DbTransaction,
  tag: string,
  key: string
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) ${lockTag(tag)}`)
}

/**
 * Takes the transaction-scoped advisory lock for `key` without waiting.
 * Returns whether the lock is now held. Like {@link acquireAdvisoryXactLock},
 * it takes a transaction so the lock outlives the statement.
 */
export async function tryAcquireAdvisoryXactLock(
  tx: DbTransaction,
  tag: string,
  key: string
): Promise<boolean> {
  const [lock] = await tx.execute<{ acquired: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS acquired ${lockTag(tag)}`
  )
  return Boolean(lock?.acquired)
}

/**
 * Tries every transaction-scoped advisory lock in `keys` in one round trip, without
 * waiting, so their order cannot deadlock. Returns whether all are held; locks taken
 * alongside a refusal stay held until the transaction ends, so a caller that sees
 * `false` should abort it.
 */
export async function tryAcquireAdvisoryXactLocks(
  tx: DbTransaction,
  tag: string,
  keys: readonly string[]
): Promise<boolean> {
  if (keys.length === 0) return true
  const [lock] = await tx.execute<{ acquired: boolean }>(sql`
    SELECT bool_and(pg_try_advisory_xact_lock(hashtextextended(key, 0))) AS acquired
    FROM unnest(${textArrayLiteral(keys)}) AS key ${lockTag(tag)}`)
  return Boolean(lock?.acquired)
}

/** One lock of an {@link acquireAdvisoryXactLocks} set. */
export interface AdvisoryXactLockRequest {
  key: string
  /** Takes the lock in shared mode, which conflicts only with exclusive holders of `key`. */
  shared: boolean
}

/**
 * Blocks until every transaction-scoped advisory lock in `locks` is held, in one round trip.
 * `jsonb_array_elements` emits elements in array order and each row's lock call runs before the
 * next row is read, so the locks are taken exactly in the order given: callers that must not
 * deadlock pass their locks in one global order. The locks release on commit or rollback.
 */
export async function acquireAdvisoryXactLocks(
  tx: DbTransaction,
  tag: string,
  locks: readonly AdvisoryXactLockRequest[]
): Promise<void> {
  if (locks.length === 0) return
  await tx.execute(sql`
    SELECT CASE WHEN (lock ->> 'shared')::boolean
      THEN pg_advisory_xact_lock_shared(hashtextextended(lock ->> 'key', 0))
      ELSE pg_advisory_xact_lock(hashtextextended(lock ->> 'key', 0))
    END
    FROM jsonb_array_elements(${JSON.stringify(locks)}::jsonb) AS lock ${lockTag(tag)}`)
}
