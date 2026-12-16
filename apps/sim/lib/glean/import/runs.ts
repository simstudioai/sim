import { db } from '@sim/db'
import { member, sourceImport, sourceImportItem, sourceImportRun } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, desc, eq, exists, inArray, or, type SQL, sql } from 'drizzle-orm'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import {
  IMPORT_SOURCE,
  itemFailed,
  itemHasObject,
  itemMayBeRetried,
  itemPending,
  itemRetryable,
  itemUpToDate,
  itemWaiting,
  ownImport,
  runUnfinished,
  tally,
} from '@/lib/glean/import/conditions'
import { turnedOff } from '@/lib/glean/import/errors'
import { GLEAN_IMPORT_NOTICE_EVENT, type GleanImportNotice } from '@/lib/glean/import/events'
import type { GleanImportRunTrigger, GleanImportSection } from '@/lib/glean/import/ledger'
import {
  type GleanImportRow,
  type GleanImportRunRow,
  type GleanRunCounts,
  type GleanRunProgress,
  readProgress,
} from '@/lib/glean/import/progress'
import { nextRunAfter, SIGN_IN_RECHECK_MINUTES } from '@/lib/glean/import/schedule'
import { type GleanImportSettingsRow, holdSettings, turnOff } from '@/lib/glean/import/settings'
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
  | 'stalled'

/** This worker no longer has the run: it was paused, taken over, canceled, or its person left. */
export class GleanRunLostError extends GleanRunStoppedError {
  constructor() {
    super('The run is no longer this worker’s')
    this.name = 'GleanRunLostError'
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
 * The person's import, created if this is the first that is heard of them, and locked, with the
 * settings held. Refused while the organization has importing turned off.
 */
export async function lockImport(
  tx: DbTransaction,
  person: GleanImportPerson,
  now: Date
): Promise<{ settings: GleanImportSettingsRow; row: GleanImportRow }> {
  const settings = await holdSettings(tx, person.organizationId)
  if (!settings?.enabled) throw turnedOff()
  await holdMembership(tx, person)
  await tx
    .insert(sourceImport)
    .values({
      id: generateId(),
      organizationId: person.organizationId,
      userId: person.userId,
      source: IMPORT_SOURCE,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
  const [row] = await tx.select().from(sourceImport).where(ownImport(person)).for('update')
  if (row.ownerLeftAt !== null) {
    /** They came back, so what was recorded of them is no longer to be deleted. */
    await tx.update(sourceImport).set({ ownerLeftAt: null }).where(eq(sourceImport.id, row.id))
  }
  return { settings, row }
}

export async function readImport(person: GleanImportPerson): Promise<GleanImportRow | null> {
  const [row] = await db.select().from(sourceImport).where(ownImport(person))
  return row ?? null
}

export async function readLatestRun(importId: string): Promise<GleanImportRunRow | null> {
  const [row] = await db
    .select()
    .from(sourceImportRun)
    .where(eq(sourceImportRun.importId, importId))
    .orderBy(desc(sourceImportRun.createdAt), desc(sourceImportRun.id))
    .limit(1)
  return row ?? null
}

/** Makes items due again that a retry may help: the named ones, or all of the person's that may do better now. */
async function reopenForRetry(
  tx: DbTransaction,
  importId: string,
  itemIds: string[] | undefined,
  now: Date
): Promise<void> {
  await tx
    .update(sourceImportItem)
    .set({ handledVersionKey: null, attempts: 0, updatedAt: now })
    .where(
      and(
        eq(sourceImportItem.importId, importId),
        itemIds
          ? and(
              inArray(sourceImportItem.id, itemIds),
              eq(sourceImportItem.selected, true),
              itemMayBeRetried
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
    if (trigger === 'scheduled') {
      /** Found due before this lock: turned off since, or another sweep has started it. */
      const due = row.keepImporting && row.nextRunAt !== null && row.nextRunAt <= now
      if (!due) throw new OrchestrationError('conflict', 'No scheduled import is due')
    }
    const [unfinished] = await tx
      .select()
      .from(sourceImportRun)
      .where(and(eq(sourceImportRun.importId, row.id), runUnfinished))
    if (unfinished) return { run: unfinished, started: false }
    if (trigger === 'retry') await reopenForRetry(tx, row.id, itemIds, now)
    if (trigger === 'scheduled') {
      /** Moved on before the run, so that one which fails cannot come due again at once. */
      await tx
        .update(sourceImport)
        .set({ nextRunAt: nextRunAfter(now, settings.syncIntervalMinutes), updatedAt: now })
        .where(eq(sourceImport.id, row.id))
    }
    const [run] = await tx
      .insert(sourceImportRun)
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
    const [person] = await tx
      .select({ organizationId: sourceImport.organizationId, userId: sourceImport.userId })
      .from(sourceImportRun)
      .innerJoin(sourceImport, eq(sourceImport.id, sourceImportRun.importId))
      .where(and(eq(sourceImportRun.id, runId), eq(sourceImport.source, IMPORT_SOURCE)))
    const settings = person && (await holdSettings(tx, person.organizationId))
    if (!settings?.enabled) return null
    const [run] = await tx
      .select()
      .from(sourceImportRun)
      .where(eq(sourceImportRun.id, runId))
      .for('update')
    if (!run) return null
    const abandoned =
      run.status === 'running' && now.getTime() - run.heartbeatAt.getTime() > RUN_STALE_AFTER_MS
    if (run.status !== 'queued' && !abandoned) return null
    const progress = readProgress(run.progress)
    if (progress.resumeAt && new Date(progress.resumeAt) > now) return null

    if (progress.claims >= MAX_IDLE_CLAIMS) {
      await endRun(
        tx,
        { runId, importId: run.importId, trigger: run.trigger as GleanImportRunTrigger },
        'stalled',
        { settings, now }
      )
      return null
    }
    const claimed = { ...progress, claims: progress.claims + 1, resumeAt: undefined }
    const lease = run.lease + 1
    await tx
      .update(sourceImportRun)
      .set({
        status: 'running',
        lease,
        progress: claimed,
        heartbeatAt: now,
        startedAt: run.startedAt ?? now,
      })
      .where(eq(sourceImportRun.id, runId))
    return {
      lease: {
        runId,
        importId: run.importId,
        lease,
        person,
        trigger: run.trigger as GleanImportRunTrigger,
      },
      progress: claimed,
    }
  })
}

/** The same question inside a statement that takes no lock, for what does no harm a moment late. */
export function stillHeld({ runId, lease }: GleanRunLease): SQL {
  return exists(
    db
      .select({ id: sourceImportRun.id })
      .from(sourceImportRun)
      .where(
        and(
          eq(sourceImportRun.id, runId),
          eq(sourceImportRun.lease, lease),
          eq(sourceImportRun.status, 'running')
        )
      )
  )
}

/** Refuses a worker that no longer has the run, and keeps the run its own until commit. */
async function holdRun(
  tx: DbTransaction,
  held: GleanRunLease,
  strength: 'share' | 'update'
): Promise<void> {
  try {
    await holdMembership(tx, held.person)
  } catch (error) {
    if (error instanceof OrganizationMembershipNotFoundError) throw new GleanRunLostError()
    throw error
  }
  const [run] = await tx
    .select({ lease: sourceImportRun.lease, status: sourceImportRun.status })
    .from(sourceImportRun)
    .where(eq(sourceImportRun.id, held.runId))
    .for(strength)
  if (!run || run.lease !== held.lease || run.status !== 'running') throw new GleanRunLostError()
}

/**
 * Runs `work` only if this worker still has the run, and keeps it that way until commit: turning
 * the import off, a takeover, or the person leaving waits for it. `update` is for work that saves
 * the run itself.
 */
export async function withRun<T>(
  held: GleanRunLease,
  strength: 'share' | 'update',
  work: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await holdRun(tx, held, strength)
    return work(tx)
  })
}

/** Saves how far the run has come. Getting anywhere clears the count of workers that did not. */
export async function saveProgressInTx(
  tx: DbTransaction,
  held: GleanRunLease,
  progress: GleanRunProgress,
  values: Partial<typeof sourceImportRun.$inferInsert> = {}
): Promise<void> {
  await tx
    .update(sourceImportRun)
    .set({ progress: { ...progress, claims: 0 }, heartbeatAt: new Date(), ...values })
    .where(eq(sourceImportRun.id, held.runId))
}

/** What each section of the run has come to, counted from the items themselves. */
async function countRun(
  tx: DbTransaction,
  held: GleanRunLease,
  progress: GleanRunProgress
): Promise<GleanRunCounts> {
  const settled = eq(sourceImportItem.settledRunId, held.runId)
  const rows = await tx
    .select({
      section: sourceImportItem.section,
      found: sql<number>`count(*)::int`,
      selected: tally(eq(sourceImportItem.selected, true)),
      imported: tally(and(settled, itemUpToDate)),
      skipped: tally(and(settled, eq(sourceImportItem.status, 'skipped'))),
      waiting: tally(and(settled, itemWaiting)),
      failed: tally(and(settled, itemFailed)),
    })
    .from(sourceImportItem)
    .where(
      and(
        eq(sourceImportItem.importId, held.importId),
        sql`(${sourceImportItem.lastSeenRunId} = ${held.runId} OR ${settled} OR ${itemPending})`
      )
    )
    .groupBy(sourceImportItem.section)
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
  await withRun(held, 'update', async (tx) =>
    saveProgressInTx(
      tx,
      held,
      { ...progress, resumeAt: resumeAt?.toISOString() },
      { status: 'queued', counts: await countRun(tx, held, progress) }
    )
  )
}

/**
 * What a person has from an import so far, for the overviews that do not read the items. Anything
 * at all makes them someone who has imported. The caller has the import locked.
 */
async function totalsOf(tx: DbTransaction, importId: string, now: Date, finished = false) {
  const [totals] = await tx
    .select({ importedCount: tally(itemHasObject), failedCount: tally(itemFailed) })
    .from(sourceImportItem)
    .where(eq(sourceImportItem.importId, importId))
  const { firstImportedAt } = sourceImport
  return {
    ...totals,
    ...((finished || totals.importedCount > 0) && {
      firstImportedAt: sql`coalesce(${firstImportedAt}, ${sql.param(now, firstImportedAt)})`,
    }),
  }
}

/**
 * Ends a run, and brings the person's import up to date with how it went: what they have so far,
 * and when to try again. A preview changes none of that. Whatever a run had yet to bring stays due,
 * so an import that stops partway goes on with the next one. The caller holds the settings, since a
 * new interval must not cross with the next run being set by the old one.
 */
async function endRun(
  tx: DbTransaction,
  run: Pick<GleanRunLease, 'runId' | 'importId' | 'trigger'>,
  error: GleanRunError | null,
  {
    settings,
    now,
    finished = false,
  }: { settings: GleanImportSettingsRow; now: Date; finished?: boolean }
): Promise<void> {
  await tx
    .update(sourceImportRun)
    .set({ status: error ? 'failed' : 'completed', error, heartbeatAt: now, completedAt: now })
    .where(eq(sourceImportRun.id, run.runId))
  const signIn = error === 'not_signed_in' || error === 'needs_reauth'
  if (run.trigger === 'preview' && !signIn) return
  const [row] = await tx
    .select({
      keepImporting: sourceImport.keepImporting,
      reconnectNotifiedAt: sourceImport.reconnectNotifiedAt,
    })
    .from(sourceImport)
    .where(eq(sourceImport.id, run.importId))
    .for('update')
  const told = signIn ? { reconnectNotifiedAt: row.reconnectNotifiedAt ?? now } : {}
  if (run.trigger === 'preview') {
    await tx.update(sourceImport).set(told).where(eq(sourceImport.id, run.importId))
    return
  }
  const totals = await totalsOf(tx, run.importId, now, finished)
  /** After a lost sign-in it is tried again the same day, so reconnecting is all there is to do. */
  const next = nextRunAfter(now, signIn ? SIGN_IN_RECHECK_MINUTES : settings.syncIntervalMinutes)
  await tx
    .update(sourceImport)
    .set({
      ...told,
      ...(finished && { lastRunCompletedAt: now }),
      ...totals,
      nextRunAt: row.keepImporting ? next : null,
      updatedAt: now,
    })
    .where(eq(sourceImport.id, run.importId))
}

/** Ends this worker's run, with the settings the next one goes by held first. */
async function endHeldRun(
  held: GleanRunLease,
  end: (tx: DbTransaction, settings: GleanImportSettingsRow) => Promise<void>
): Promise<void> {
  await db.transaction(async (tx) => {
    const settings = await holdSettings(tx, held.person.organizationId)
    if (!settings) throw new GleanRunLostError()
    await holdRun(tx, held, 'update')
    await end(tx, settings)
  })
}

/** Ends a run that did what it could. One that could not list everything ends as failed. */
export async function finishRun(held: GleanRunLease, progress: GleanRunProgress): Promise<void> {
  await endHeldRun(held, async (tx, settings) => {
    await saveProgressInTx(tx, held, progress, { counts: await countRun(tx, held, progress) })
    const error = progress.unlisted.length > 0 ? 'glean_unavailable' : null
    await endRun(tx, held, error, { settings, now: new Date(), finished: true })
  })
}

/** Ends a run that cannot go on. */
export async function failRun(held: GleanRunLease, error: GleanRunError): Promise<void> {
  await endHeldRun(held, (tx, settings) => endRun(tx, held, error, { settings, now: new Date() }))
}

/**
 * Ends what goes on by itself for a person who stops their import: a run the schedule started, and
 * one that is parked and would go on once the import is turned on again. One they started and that
 * is going finishes.
 */
export async function cancelOwnRun(
  tx: DbTransaction,
  person: GleanImportPerson,
  now: Date
): Promise<void> {
  const [run] = await tx
    .update(sourceImportRun)
    .set({ status: 'canceled', completedAt: now })
    .where(
      and(
        inArray(
          sourceImportRun.importId,
          tx.select({ id: sourceImport.id }).from(sourceImport).where(ownImport(person))
        ),
        runUnfinished,
        or(eq(sourceImportRun.status, 'paused'), eq(sourceImportRun.trigger, 'scheduled'))
      )
    )
    .returning({ importId: sourceImportRun.importId, trigger: sourceImportRun.trigger })
  if (!run || run.trigger === 'preview') return
  const { importId } = run
  await tx
    .select({ id: sourceImport.id })
    .from(sourceImport)
    .where(eq(sourceImport.id, importId))
    .for('update')
  await tx
    .update(sourceImport)
    .set({ ...(await totalsOf(tx, importId, now)), updatedAt: now })
    .where(eq(sourceImport.id, importId))
}

/**
 * Turns the import off for an organization whose Glean registration stopped working, and tells its
 * admins. Nobody's import can go on until one of them has fixed it and turned it on, and each then
 * goes on from where it stood. Only a worker that still has its run may say so: one held up since
 * may be speaking of a registration that was fixed meanwhile.
 */
export async function stopForRegistration(held: GleanRunLease): Promise<void> {
  const { organizationId } = held.person
  await db.transaction(async (tx) => {
    const settings = await holdSettings(tx, organizationId, 'update')
    if (!settings?.enabled) return
    await holdRun(tx, held, 'update')
    await turnOff(tx, organizationId)
    const admins = await tx
      .select({ userId: member.userId })
      .from(member)
      .where(
        and(eq(member.organizationId, organizationId), inArray(member.role, ['owner', 'admin']))
      )
    await enqueueOutboxEvents<GleanImportNotice>(
      tx,
      GLEAN_IMPORT_NOTICE_EVENT,
      admins.map(({ userId }) => ({ kind: 'registration_rejected', organizationId, userId }))
    )
  })
}
