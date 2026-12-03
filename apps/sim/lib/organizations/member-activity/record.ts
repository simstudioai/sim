import { createHash } from 'node:crypto'
import { db } from '@sim/db'
import { member, organizationMemberActivityDaily, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sql } from 'drizzle-orm'
import { getRedisClient } from '@/lib/core/config/redis'
import type { ResourceScope } from '@/lib/core/resource-scope'

const logger = createLogger('OrganizationMemberActivity')

/** Where a member used Sim: the organization Assistant, an agent chat, the Search page, the Search MCP server, the Slack app, or a workflow they ran themselves. */
export type MemberActivitySurface = (typeof organizationMemberActivityDaily.$inferSelect)['surface']

/** An organization chat in Assistant mode is Assistant use; every other chat turn is agent use. */
export function chatTurnSurface(
  isOrganizationChat: boolean,
  mode: string | undefined
): MemberActivitySurface {
  return isOrganizationChat && mode === 'assistant' ? 'assistant' : 'agent'
}

/**
 * A workflow run counts as its person's use only when they started it themselves: from the editor
 * (`manual`) or with their own credential (`api`). Child, table, schedule and webhook runs do not.
 */
export function isPersonWorkflowRun(
  useAuthenticatedUserAsActor: boolean,
  triggerType: string
): boolean {
  return useAuthenticatedUserAsActor && (triggerType === 'manual' || triggerType === 'api')
}

interface PendingActivity {
  userId: string
  surface: MemberActivitySurface
  scope: ResourceScope
  day: string
  count: number
  firstAt: Date
  lastAt: Date
}

const FLUSH_INTERVAL_MS = 5_000
/** Distinct (scope, person, surface, day) keys held before a flush is forced, and rows per write. */
const FLUSH_THRESHOLD = 500
/** Keys held while writes are failing or slow; a new key past this is dropped, as analytics. */
const MAX_PENDING = 10_000

let pending = new Map<string, PendingActivity>()
let timer: ReturnType<typeof setInterval> | undefined
let handlersRegistered = false
/** The flush being written; flushes run one after another, never overlapping. */
let inFlight: Promise<void> = Promise.resolve()
/** Whether a flush is already waiting behind {@link inFlight}, so no second one queues. */
let flushQueued: Promise<void> | undefined
let droppedKeys = 0
/** Set once the process starts shutting down: every later use is written at once. */
let draining = false

function scopeId(scope: ResourceScope): string {
  return scope.kind === 'organization' ? scope.organizationId : scope.workspaceId
}

function ensureBackground(): void {
  if (timer) return
  timer = setInterval(() => void flushMemberActivity(), FLUSH_INTERVAL_MS)
  timer.unref?.()
}

/**
 * Called when a process starts (server boot, each Trigger.dev attempt), before any use is recorded.
 * Only the first call registers handlers, so a process that recorded nothing yet still knows it is
 * shutting down when a draining request records its use.
 */
export function startMemberActivityRecorder(): void {
  if (handlersRegistered) return
  handlersRegistered = true
  const onExit = async () => {
    draining = true
    await flushMemberActivity()
  }
  process.once('SIGTERM', onExit)
  process.once('SIGINT', onExit)
  process.once('beforeExit', onExit)
}

/**
 * Counts one use of a surface by a person, on the current UTC day, for the organization that owns
 * the scope: the organization itself, or the workspace's. Uses are added up in this process and
 * written together every few seconds and on shutdown, so the action never waits on the database
 * and repeated uses cost one row update per flush. A person who is not a member of that
 * organization, or a workspace without one, records nothing. Content-free and never throws.
 */
export function recordMemberActivity(input: {
  userId: string
  surface: MemberActivitySurface
  scope: ResourceScope
}): void {
  const now = new Date()
  const day = now.toISOString().slice(0, 10)
  const key = JSON.stringify([
    input.scope.kind,
    scopeId(input.scope),
    input.userId,
    input.surface,
    day,
  ])
  const existing = pending.get(key)
  if (existing) {
    existing.count += 1
    existing.lastAt = now
  } else if (pending.size >= MAX_PENDING) {
    droppedKeys += 1
  } else {
    pending.set(key, { ...input, day, count: 1, firstAt: now, lastAt: now })
  }
  /** Requests still draining after a shutdown signal write their uses before the process exits. */
  if (draining || pending.size >= FLUSH_THRESHOLD) void flushMemberActivity()
  else ensureBackground()
}

/**
 * Writes every pending use, after any flush already writing, so flushes never overlap and
 * awaiting one also awaits the write before it; while one waits to run, later calls share it.
 * Uses that resolve to the same organization row (an organization and one of its workspaces) are
 * summed before the upsert. A failed write is logged and its uses dropped, as analytics, rather
 * than carried into the next flush.
 */
export function flushMemberActivity(): Promise<void> {
  if (flushQueued) return flushQueued
  const queued = inFlight
    .then(() => {
      flushQueued = undefined
      return writePending()
    })
    // A flush that fails unexpectedly must not leave every later one waiting behind it.
    .catch((error: unknown) => {
      flushQueued = undefined
      logger.warn('Organization member activity flush failed', { error: getErrorMessage(error) })
    })
  flushQueued = queued
  inFlight = queued
  return queued
}

async function writePending(): Promise<void> {
  if (droppedKeys) {
    logger.warn('Dropped organization member activity while writes were behind', { droppedKeys })
    droppedKeys = 0
  }
  if (!pending.size) return
  const entries = [...pending.values()]
  pending = new Map()
  for (let start = 0; start < entries.length; start += FLUSH_THRESHOLD)
    await writeBatch(entries.slice(start, start + FLUSH_THRESHOLD))
}

async function writeBatch(batch: PendingActivity[]): Promise<void> {
  const rows = batch.map(
    (entry) => sql`(${entry.scope.kind}::text, ${scopeId(entry.scope)}::text,
      ${entry.userId}::text, ${entry.surface}::text, ${entry.day}::date, ${entry.count}::int,
      ${entry.firstAt.toISOString()}::timestamptz, ${entry.lastAt.toISOString()}::timestamptz)`
  )
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`)
      await tx.execute(sql`
        INSERT INTO ${organizationMemberActivityDaily}
          (organization_id, user_id, day, surface, event_count, first_at, last_at)
        SELECT m.organization_id, m.user_id, v.day, v.surface,
          sum(v.uses)::int, min(v.first_at), max(v.last_at)
        FROM (VALUES ${sql.join(rows, sql`, `)})
          AS v(scope_kind, scope_id, user_id, surface, day, uses, first_at, last_at)
        LEFT JOIN ${workspace} w ON v.scope_kind = 'workspace' AND w.id = v.scope_id
        JOIN ${member} m ON m.user_id = v.user_id AND m.organization_id =
          CASE WHEN v.scope_kind = 'organization' THEN v.scope_id ELSE w.organization_id END
        GROUP BY m.organization_id, m.user_id, v.day, v.surface
        ORDER BY m.organization_id, v.day, v.surface, m.user_id
        ON CONFLICT (organization_id, day, surface, user_id) DO UPDATE SET
          event_count = ${organizationMemberActivityDaily}.event_count + EXCLUDED.event_count,
          first_at = LEAST(${organizationMemberActivityDaily}.first_at, EXCLUDED.first_at),
          last_at = GREATEST(${organizationMemberActivityDaily}.last_at, EXCLUDED.last_at)`)
    })
  } catch (error) {
    logger.warn('Failed to record organization member activity', {
      uses: batch.length,
      error: getErrorMessage(error),
    })
  }
}

/** How long the same search by the same person counts once: refetches and re-renders repeat it. */
const SEARCH_REPEAT_WINDOW_MS = 60_000

/**
 * Counts a Search page query as one `search` use. Only the Search page counts (other surfaces of
 * the same search use case record their own activity), and the same query with the same filters
 * by the same person counts once a minute on each UTC day, across every app replica, so the page
 * refetching it is not counted as new use. If the shared check is unavailable the query counts.
 */
export async function recordSearchPageActivity(input: {
  surface: string | undefined
  userId: string | undefined
  scope: ResourceScope
  search: unknown
}): Promise<void> {
  if (input.surface !== 'dashboard' || !input.userId) return
  const day = new Date().toISOString().slice(0, 10)
  const key = `member-activity:search:${createHash('sha256')
    .update(JSON.stringify([input.userId, input.scope, input.search, day]))
    .digest('base64url')}`
  try {
    const first = await getRedisClient().set(key, '1', 'PX', SEARCH_REPEAT_WINDOW_MS, 'NX')
    if (first === null) return
  } catch (error) {
    logger.warn('Search repeat check unavailable; counting the query', {
      error: getErrorMessage(error),
    })
  }
  recordMemberActivity({ userId: input.userId, surface: 'search', scope: input.scope })
}
