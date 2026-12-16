import { db } from '@sim/db'
import { gleanImport, gleanImportItem, gleanImportRun } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import {
  itemFailed,
  itemHasObject,
  itemPending,
  itemRetryable,
  itemUpToDate,
  itemWaiting,
  ownImport,
  runUnfinished,
  tally,
} from '@/lib/glean/import/conditions'
import { notSetUp, paused, shutOff } from '@/lib/glean/import/errors'
import type { GleanImportRunTrigger, GleanImportSection } from '@/lib/glean/import/ledger'
import {
  type GleanImportRow,
  type GleanImportRunRow,
  type GleanRunCounts,
  type GleanRunProgress,
  readProgress,
} from '@/lib/glean/import/progress'
import { nextDailyRun, SIGN_IN_RECHECK_MS } from '@/lib/glean/import/schedule'
import {
  type GleanImportSettingsRow,
  holdSettings,
  readSettings,
} from '@/lib/glean/import/settings'
import { GleanRunStoppedError } from '@/lib/glean/import/source'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { holdMembership } from '@/lib/meetings/access'

/** A run whose worker has not been heard from for this long is taken over. */
export const RUN_STALE_AFTER_MS = 10 * 60_000
/** Workers that may take a run up and get nowhere before it is given up. */
const MAX_IDLE_CLAIMS = 5

/** Why a run stopped, as a code. */
export type GleanRunError =
  | 'not_registered'
  | 'not_signed_in'
  | 'needs_reauth'
  | 'different_glean_person'
  | 'glean_unavailable'
  | 'shut_off'
  | 'stalled'

/** This worker no longer has the run: it was paused, taken over, canceled, or its person left. */
export class GleanRunLostError extends GleanRunStoppedError {
  constructor() {
    super('The run is no longer this worker’s')
    this.name = 'GleanRunLostError'
  }
}

/** Glean has shut off since the run was taken up, so nothing more of it may be written. */
export class GleanShutOffError extends GleanRunStoppedError {
  constructor() {
    super('Glean has shut off')
    this.name = 'GleanShutOffError'
  }
}

/** One worker's hold on a run. Every write it makes checks that the hold still stands. */
export interface GleanRunLease {
  runId: string
  importId: string
  lease: number
  person: GleanImportPerson
  trigger: GleanImportRunTrigger
}

/**
 * The person's import, created if this is the first that is heard of them, and locked. It exists
 * only where the organization has settings, because those are what its deletion goes by.
 */
export async function lockImport(
  tx: DbTransaction,
  person: GleanImportPerson,
  now: Date
): Promise<{ settings: GleanImportSettingsRow; row: GleanImportRow }> {
  const settings = await holdSettings(tx, person.organizationId)
  if (!settings) throw notSetUp()
  await holdMembership(tx, person)
  await tx
    .insert(gleanImport)
    .values({ id: generateId(), ...person, createdAt: now, updatedAt: now })
    .onConflictDoNothing()
  const [row] = await tx.select().from(gleanImport).where(ownImport(person)).for('update')
  return { settings, row }
}

export async function readImport(person: GleanImportPerson): Promise<GleanImportRow | null> {
  const [row] = await db.select().from(gleanImport).where(ownImport(person))
  return row ?? null
}

export async function readLatestRun(importId: string): Promise<GleanImportRunRow | null> {
  const [row] = await db
    .select()
    .from(gleanImportRun)
    .where(eq(gleanImportRun.importId, importId))
    .orderBy(desc(gleanImportRun.createdAt), desc(gleanImportRun.id))
    .limit(1)
  return row ?? null
}

/** Makes failed items due again: the named ones, or all of the person's that may do better now. */
async function reopenFailed(
  tx: DbTransaction,
  importId: string,
  itemIds: string[] | undefined,
  now: Date
): Promise<void> {
  await tx
    .update(gleanImportItem)
    .set({ handledVersionKey: null, attempts: 0, updatedAt: now })
    .where(
      and(
        eq(gleanImportItem.importId, importId),
        itemIds
          ? and(
              inArray(gleanImportItem.id, itemIds),
              eq(gleanImportItem.selected, true),
              itemFailed
            )
          : itemRetryable
      )
    )
}

/** Starts a run for a person, or answers with the one already going. */
export async function startRun(
  person: GleanImportPerson,
  trigger: GleanImportRunTrigger,
  { itemIds, now = new Date() }: { itemIds?: string[]; now?: Date } = {}
): Promise<{ run: GleanImportRunRow; started: boolean }> {
  return db.transaction(async (tx) => {
    const { settings, row } = await lockImport(tx, person, now)
    if (settings.pausedAt) throw paused()
    if (settings.shutoffAt <= now) throw shutOff()
    if (trigger === 'scheduled') {
      /** Found due before this lock: turned off since, or another sweep has started it. */
      const due = row.keepImporting && row.nextRunAt !== null && row.nextRunAt <= now
      if (!due) throw new OrchestrationError('conflict', 'No daily import is due')
    }
    const [unfinished] = await tx
      .select()
      .from(gleanImportRun)
      .where(and(eq(gleanImportRun.importId, row.id), runUnfinished))
    if (unfinished) return { run: unfinished, started: false }
    if (trigger === 'retry') await reopenFailed(tx, row.id, itemIds, now)
    if (trigger === 'scheduled') {
      /** Moved on before the run, so that one which fails cannot come due again at once. */
      await tx
        .update(gleanImport)
        .set({ nextRunAt: nextDailyRun(now, settings.shutoffAt), updatedAt: now })
        .where(eq(gleanImport.id, row.id))
    }
    const [run] = await tx
      .insert(gleanImportRun)
      .values({
        id: generateId(),
        importId: row.id,
        trigger,
        progress: itemIds ? { retryIds: itemIds } : {},
        heartbeatAt: now,
        createdAt: now,
      })
      .returning()
    return { run, started: true }
  })
}

/**
 * Takes a run up: one that is waiting for a worker, or whose worker has gone silent. Null when
 * there is nothing to do, or another worker has it.
 */
export async function claimRun(
  runId: string
): Promise<{ lease: GleanRunLease; progress: GleanRunProgress } | null> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const [run] = await tx
      .select()
      .from(gleanImportRun)
      .where(eq(gleanImportRun.id, runId))
      .for('update')
    if (!run) return null
    const abandoned =
      run.status === 'running' && now.getTime() - run.heartbeatAt.getTime() > RUN_STALE_AFTER_MS
    if (run.status !== 'queued' && !abandoned) return null
    const progress = readProgress(run.progress)
    if (progress.resumeAt && new Date(progress.resumeAt) > now) return null

    const [row] = await tx
      .select({ organizationId: gleanImport.organizationId, userId: gleanImport.userId })
      .from(gleanImport)
      .where(eq(gleanImport.id, run.importId))
    const settings = row && (await readSettings(row.organizationId, tx))
    if (!settings || settings.pausedAt) return null
    const error: GleanRunError | null =
      settings.shutoffAt <= now ? 'shut_off' : progress.claims >= MAX_IDLE_CLAIMS ? 'stalled' : null
    if (error) {
      await endRun(
        tx,
        { runId, importId: run.importId, trigger: run.trigger as GleanImportRunTrigger },
        error,
        {
          shutoffAt: settings.shutoffAt,
          now,
        }
      )
      return null
    }
    const claimed = { ...progress, claims: progress.claims + 1, resumeAt: undefined }
    const lease = run.lease + 1
    await tx
      .update(gleanImportRun)
      .set({
        status: 'running',
        lease,
        progress: claimed,
        heartbeatAt: now,
        startedAt: run.startedAt ?? now,
      })
      .where(eq(gleanImportRun.id, runId))
    return {
      lease: {
        runId,
        importId: run.importId,
        lease,
        person: row,
        trigger: run.trigger as GleanImportRunTrigger,
      },
      progress: claimed,
    }
  })
}

/**
 * Runs `work` only if this worker still has the run, and keeps it that way until commit: a pause,
 * a takeover, or the person leaving waits for it. `update` is for work that saves the run itself.
 * Nothing but the run's own ending is written once Glean has shut off.
 */
export async function withRun<T>(
  held: GleanRunLease,
  strength: 'share' | 'update',
  work: (tx: DbTransaction, shutoffAt: Date) => Promise<T>,
  { ending = false } = {}
): Promise<T> {
  return db.transaction(async (tx) => {
    try {
      await holdMembership(tx, held.person)
    } catch (error) {
      if (error instanceof OrganizationMembershipNotFoundError) throw new GleanRunLostError()
      throw error
    }
    const [run] = await tx
      .select({ lease: gleanImportRun.lease, status: gleanImportRun.status })
      .from(gleanImportRun)
      .where(eq(gleanImportRun.id, held.runId))
      .for(strength)
    if (!run || run.lease !== held.lease || run.status !== 'running') throw new GleanRunLostError()
    const settings = await readSettings(held.person.organizationId, tx)
    if (!settings) throw new GleanRunLostError()
    if (!ending && settings.shutoffAt <= new Date()) throw new GleanShutOffError()
    return work(tx, settings.shutoffAt)
  })
}

/** Saves how far the run has come. Getting anywhere clears the count of workers that did not. */
export async function saveProgressInTx(
  tx: DbTransaction,
  held: GleanRunLease,
  progress: GleanRunProgress,
  values: Partial<typeof gleanImportRun.$inferInsert> = {}
): Promise<void> {
  await tx
    .update(gleanImportRun)
    .set({ progress: { ...progress, claims: 0 }, heartbeatAt: new Date(), ...values })
    .where(eq(gleanImportRun.id, held.runId))
}

/** What each section of the run has come to, counted from the items themselves. */
async function countRun(
  tx: DbTransaction,
  held: GleanRunLease,
  progress: GleanRunProgress
): Promise<GleanRunCounts> {
  const settled = eq(gleanImportItem.settledRunId, held.runId)
  const rows = await tx
    .select({
      section: gleanImportItem.section,
      found: sql<number>`count(*)::int`,
      selected: tally(eq(gleanImportItem.selected, true)),
      imported: tally(and(settled, itemUpToDate)),
      skipped: tally(and(settled, eq(gleanImportItem.status, 'skipped'))),
      waiting: tally(and(settled, itemWaiting)),
      failed: tally(and(settled, itemFailed)),
    })
    .from(gleanImportItem)
    .where(
      and(
        eq(gleanImportItem.importId, held.importId),
        sql`(${gleanImportItem.lastSeenRunId} = ${held.runId} OR ${settled} OR ${itemPending})`
      )
    )
    .groupBy(gleanImportItem.section)
  const counts: GleanRunCounts = {}
  for (const { section, ...row } of rows) {
    const key = section as GleanImportSection
    counts[key] = { ...row, notImportable: progress.notImportable[key] ?? 0 }
  }
  for (const [section, notImportable] of Object.entries(progress.notImportable)) {
    counts[section as GleanImportSection] ??= {
      found: 0,
      selected: 0,
      imported: 0,
      skipped: 0,
      waiting: 0,
      failed: 0,
      notImportable,
    }
  }
  return counts
}

/** Saves progress together with the counts the person watches. */
export async function saveCounts(held: GleanRunLease, progress: GleanRunProgress): Promise<void> {
  await withRun(held, 'update', async (tx) =>
    saveProgressInTx(tx, held, progress, { counts: await countRun(tx, held, progress) })
  )
}

/** Puts the run back for another worker, at once or not before `resumeAt`. */
export async function handBackRun(
  held: GleanRunLease,
  progress: GleanRunProgress,
  resumeAt?: Date
): Promise<void> {
  await withRun(
    held,
    'update',
    async (tx) =>
      saveProgressInTx(
        tx,
        held,
        { ...progress, resumeAt: resumeAt?.toISOString() },
        { status: 'queued', counts: await countRun(tx, held, progress) }
      ),
    { ending: true }
  )
}

/**
 * Ends a run, and brings the person's import up to date with how it went: what they have so far,
 * and when to try again. A preview changes none of that. Whatever a run had yet to bring stays due,
 * so an import that stops partway goes on with the next one.
 */
async function endRun(
  tx: DbTransaction,
  run: Pick<GleanRunLease, 'runId' | 'importId' | 'trigger'>,
  error: GleanRunError | null,
  { shutoffAt, now, finished = false }: { shutoffAt: Date; now: Date; finished?: boolean }
): Promise<void> {
  await tx
    .update(gleanImportRun)
    .set({ status: error ? 'failed' : 'completed', error, heartbeatAt: now, completedAt: now })
    .where(eq(gleanImportRun.id, run.runId))
  const signIn = error === 'not_signed_in' || error === 'needs_reauth'
  if (run.trigger === 'preview' && !signIn) return
  const [row] = await tx
    .select({
      firstImportedAt: gleanImport.firstImportedAt,
      keepImporting: gleanImport.keepImporting,
      reconnectNotifiedAt: gleanImport.reconnectNotifiedAt,
    })
    .from(gleanImport)
    .where(eq(gleanImport.id, run.importId))
    .for('update')
  const told = signIn ? { reconnectNotifiedAt: row.reconnectNotifiedAt ?? now } : {}
  if (run.trigger === 'preview') {
    await tx.update(gleanImport).set(told).where(eq(gleanImport.id, run.importId))
    return
  }
  const [totals] = await tx
    .select({ imported: tally(itemHasObject), failed: tally(itemFailed) })
    .from(gleanImportItem)
    .where(eq(gleanImportItem.importId, run.importId))
  /** After a lost sign-in it is tried again the same day, so reconnecting is all there is to do. */
  const next = nextDailyRun(now, shutoffAt, signIn ? SIGN_IN_RECHECK_MS : undefined)
  await tx
    .update(gleanImport)
    .set({
      ...told,
      firstImportedAt: row.firstImportedAt ?? (finished || totals.imported > 0 ? now : null),
      ...(finished && { lastRunCompletedAt: now }),
      importedCount: totals.imported,
      failedCount: totals.failed,
      nextRunAt: row.keepImporting ? next : null,
      updatedAt: now,
    })
    .where(eq(gleanImport.id, run.importId))
}

/** Ends a run that did what it could. One that could not list everything ends as failed. */
export async function finishRun(held: GleanRunLease, progress: GleanRunProgress): Promise<void> {
  const finish = async (tx: DbTransaction, shutoffAt: Date) => {
    await saveProgressInTx(tx, held, progress, { counts: await countRun(tx, held, progress) })
    const error = progress.unlisted.length > 0 ? 'glean_unavailable' : null
    await endRun(tx, held, error, {
      shutoffAt,
      now: new Date(),
      finished: true,
    })
  }
  await withRun(held, 'update', finish, { ending: true })
}

/** Ends a run that cannot go on. */
export async function failRun(held: GleanRunLease, error: GleanRunError): Promise<void> {
  const fail = (tx: DbTransaction, shutoffAt: Date) =>
    endRun(tx, held, error, { shutoffAt, now: new Date() })
  await withRun(held, 'update', fail, { ending: true })
}
