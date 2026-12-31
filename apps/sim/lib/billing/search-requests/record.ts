import { db } from '@sim/db'
import { copilotRuns, organizationSearchRequest } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm'
import type {
  SearchRequestResult,
  SearchRequestSurface,
  SearchRequestType,
} from '@/lib/billing/search-requests/types'

const logger = createLogger('SearchRequests')

interface SearchRequestInput {
  organizationId: string
  /** The person the request ran as; null when none could be identified. */
  userId: string | null
  type: SearchRequestType
  surface: SearchRequestSurface
  startedAt: Date
  authKind?: string
  clientName?: string | null
  chatId?: string
  executionId?: string
}

function requestValues(id: string, input: SearchRequestInput) {
  return {
    id,
    organizationId: input.organizationId,
    userId: input.userId,
    requestType: input.type,
    surface: input.surface,
    authKind: input.authKind,
    clientName: input.clientName,
    chatId: input.chatId,
    executionId: input.executionId,
    createdAt: input.startedAt,
  }
}

/**
 * Writes one record, trying twice. Never throws: a request must not fail, or a delivered answer be
 * lost, over the record kept of it.
 */
async function writeRecord(action: string, write: () => Promise<unknown>): Promise<void> {
  try {
    await write().catch(write)
  } catch (error) {
    logger.error('Search request record was not written', { action, error: getErrorMessage(error) })
  }
}

/** Opens an answer's record under its message ID, before the Assistant starts on it. */
export async function openSearchAnswer(
  id: string,
  input: Omit<SearchRequestInput, 'type'>
): Promise<void> {
  await writeRecord('open', () =>
    db
      .insert(organizationSearchRequest)
      .values({ ...requestValues(id, { ...input, type: 'answer' }), outcome: 'pending' })
      .onConflictDoNothing({ target: organizationSearchRequest.id })
  )
}

/** Ties an open answer to its model run's cost callbacks. A run that opened no answer has no row. */
export async function linkSearchAnswerCost(id: string, billingRequestId: string): Promise<void> {
  await writeRecord('link', () =>
    db
      .update(organizationSearchRequest)
      .set({ billingRequestId })
      .where(
        and(
          eq(organizationSearchRequest.id, id),
          isNull(organizationSearchRequest.billingRequestId)
        )
      )
  )
}

/**
 * Raises an answer's recorded cost to its run's latest cumulative cost. Callbacks repeat and can
 * arrive out of order, or after the answer ends.
 */
export async function recordSearchAnswerCost(
  billingRequestId: string,
  cumulativeCost: number
): Promise<void> {
  await writeRecord('cost', () =>
    db
      .update(organizationSearchRequest)
      .set({
        cost: sql`greatest(${organizationSearchRequest.cost}, ${cumulativeCost.toString()}::numeric)`,
      })
      .where(eq(organizationSearchRequest.billingRequestId, billingRequestId))
  )
}

const ENDED_NOW = {
  completedAt: sql`now()`,
  durationMs: sql`least(extract(epoch FROM now() - ${organizationSearchRequest.createdAt}) * 1000, 2147483647)::integer`,
}

/**
 * Ends an open answer once; an answer that already ended keeps how it ended.
 * {@link closeAbandonedSearchAnswers} ends one left open.
 */
export async function closeSearchAnswer(id: string, outcome: SearchRequestResult): Promise<void> {
  await writeRecord('close', () =>
    db
      .update(organizationSearchRequest)
      .set({ outcome, ...ENDED_NOW })
      .where(
        and(eq(organizationSearchRequest.id, id), eq(organizationSearchRequest.outcome, 'pending'))
      )
  )
}

/** How long an answer's own process has to close it once its run ends. */
const CLOSE_GRACE_MINUTES = 10
/** Longer than any answer runs, so one still open has lost the process that was writing it. */
const ABANDONED_HOURS = 24

/**
 * Ends the answers their own process never closed: as their run ended, or as failed once no run
 * can still be writing them.
 */
export async function closeAbandonedSearchAnswers(): Promise<number> {
  const closed = await db.execute(sql`
    UPDATE ${organizationSearchRequest} request
    SET outcome = CASE run.status WHEN 'complete' THEN 'success' WHEN 'cancelled' THEN 'cancelled' ELSE 'error' END,
        completed_at = coalesce(run.completed_at AT TIME ZONE 'UTC', now()),
        duration_ms = greatest(0, least(2147483647, extract(epoch FROM coalesce(run.completed_at AT TIME ZONE 'UTC', now()) - abandoned.created_at) * 1000))::integer
    FROM ${organizationSearchRequest} abandoned
    LEFT JOIN ${copilotRuns} run ON run.stream_id = abandoned.id
    WHERE request.id = abandoned.id
      AND request.outcome = 'pending'
      AND abandoned.outcome = 'pending'
      AND (
        (run.status IN ('complete', 'error', 'cancelled')
          AND abandoned.created_at < now() - make_interval(mins => ${CLOSE_GRACE_MINUTES}::int)
          AND run.completed_at < (now() AT TIME ZONE 'UTC') - make_interval(mins => ${CLOSE_GRACE_MINUTES}::int))
        OR abandoned.created_at < now() - make_interval(hours => ${ABANDONED_HOURS}::int)
      )
    RETURNING request.id
  `)
  return closed.length
}

/** Records a finished request, or ends the answer already open under `id`. */
export async function recordSearchRequest({
  id = generateId(),
  outcome,
  ...input
}: SearchRequestInput & { id?: string; outcome: SearchRequestResult }): Promise<void> {
  const completedAt = new Date()
  const ended = {
    outcome,
    completedAt,
    durationMs: Math.max(0, completedAt.getTime() - input.startedAt.getTime()),
  }
  await writeRecord('record', () =>
    db
      .insert(organizationSearchRequest)
      .values({ ...requestValues(id, input), ...ended })
      .onConflictDoUpdate({
        target: organizationSearchRequest.id,
        set: ended,
        /** A search that failed and then succeeded on its retry is one successful request. */
        setWhere: or(
          eq(organizationSearchRequest.outcome, 'pending'),
          and(
            eq(organizationSearchRequest.requestType, 'search'),
            ne(organizationSearchRequest.outcome, 'success'),
            sql`excluded.outcome = 'success'`
          )
        ),
      })
  )
}
