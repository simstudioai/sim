import { db } from '@sim/db'
import { member, sourceImport, sourceImportItem, sourceImportRun } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { generateId } from '@sim/utils/id'
import { and, asc, desc, eq, inArray, isNull, notInArray, or, type SQL, sql } from 'drizzle-orm'
import { acquireSharedOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  OrganizationMembershipNotFoundError,
  requireOrganizationSubjectMembership,
} from '@/lib/core/application/organization-authorization'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  type GleanImportActor,
  IMPORT_SOURCE,
  itemFailed,
  itemHasObject,
  itemLive,
  itemMayBeRetried,
  itemPending,
  itemRetryable,
  itemUpToDate,
  itemWaiting,
  ownImport,
  tally,
} from '@/lib/glean/import/conditions'
import { turnedOff } from '@/lib/glean/import/errors'
import { GLEAN_IMPORT_NOTICE_EVENT, type GleanImportNotice } from '@/lib/glean/import/events'
import type {
  GleanImportRunTrigger,
  GleanImportSection,
  GleanRunError,
} from '@/lib/glean/import/ledger'
import {
  type GleanImportRow,
  type GleanRunCounts,
  type GleanRunProgress,
  readProgress,
} from '@/lib/glean/import/progress'
import { nextRunAfter, SIGN_IN_RECHECK_MINUTES } from '@/lib/glean/import/schedule'
import { type GleanImportSettingsRow, holdSettings, turnOff } from '@/lib/glean/import/settings'
import { GleanRunStoppedError } from '@/lib/glean/import/source'
import { type GleanItemTick, tickItems } from '@/lib/glean/import/ticking'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import { runUnfinished } from '@/lib/source-import/unfinished'

/** A run whose worker has not been heard from for this long is taken over. */
export const RUN_STALE_AFTER_MS = 10 * 60_000
/** Workers that may take a run up and get nowhere before it is given up. */
const MAX_IDLE_CLAIMS = 5

/** This worker no longer has the run: it was paused, taken over, canceled, or its person left. */
export class GleanRunLostError extends GleanRunStoppedError {
  constructor() {
    super('The run is no longer this worker’s')
    this.name = 'GleanRunLostError'
  }
}

/** Who started the organization's run is no longer an admin, so nothing more of it may be written. */
export class GleanAdminLostError extends GleanRunStoppedError {
  constructor() {
    super('The run has no admin any more')
    this.name = 'GleanAdminLostError'
  }
}

/** One worker's hold on a run. Every write it makes checks that the hold still stands. */
export interface GleanRunLease {
  runId: string
  importId: string
  lease: number
  /** For the organization's import, the admin who started the run. */
  person: GleanImportActor
  trigger: GleanImportRunTrigger
}

/** A run and whose import it is of, whoever works on it. */
type RunInImport = Pick<GleanRunLease, 'runId' | 'importId'> & {
  person: Pick<GleanImportActor, 'scope'>
}

/**
 * A run as whoever watches it sees it. Its progress, and what was confirmed as it started, are only
 * its worker's, and can be long.
 */
export const runColumns = {
  id: sourceImportRun.id,
  trigger: sourceImportRun.trigger,
  startedBy: sourceImportRun.startedBy,
  status: sourceImportRun.status,
  error: sourceImportRun.error,
  counts: sourceImportRun.counts,
  createdAt: sourceImportRun.createdAt,
  startedAt: sourceImportRun.startedAt,
  completedAt: sourceImportRun.completedAt,
}
export type GleanImportRunRow = Pick<typeof sourceImportRun.$inferSelect, keyof typeof runColumns>

/** Refuses anyone without the role, and keeps it theirs until commit. */
export async function holdRole(
  tx: DbTransaction,
  { userId, organizationId }: GleanImportPerson,
  role: 'member' | 'admin'
): Promise<void> {
  await requireOrganizationSubjectMembership(
    authenticatedPerson(userId),
    organizationId,
    role,
    'none',
    undefined,
    {
      executor: tx,
      forShare: true,
    }
  )
}

/**
 * Locks an import, so that nothing is listed, ticked or started meanwhile. Whatever changes many of
 * its items takes this first: two such changes would lock the items in different orders.
 */
export async function lockImportRow(tx: DbTransaction, importId: string): Promise<GleanImportRow> {
  const [row] = await tx
    .select()
    .from(sourceImport)
    .where(eq(sourceImport.id, importId))
    .for('update')
  return row
}

/**
 * The actor's import, created if this is the first that is heard of it, and locked, with the
 * settings held. Refused while the organization has importing turned off.
 */
async function lockImport(
  tx: DbTransaction,
  actor: GleanImportActor,
  now: Date
): Promise<{ settings: GleanImportSettingsRow; row: GleanImportRow }> {
  const { organizationId, userId, scope } = actor
  const settings = await holdSettings(tx, organizationId)
  if (!settings?.enabled) throw turnedOff()
  await holdRole(tx, actor, scope === 'organization' ? 'admin' : 'member')
  await tx
    .insert(sourceImport)
    .values({
      id: generateId(),
      organizationId,
      source: IMPORT_SOURCE,
      ...(scope === 'organization' ? { scope, keepImporting: false } : { userId }),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
  const [row] = await tx.select().from(sourceImport).where(ownImport(actor)).for('update')
  if (row.ownerLeftAt !== null) {
    // They came back, so what was recorded of them is no longer to be deleted.
    await tx.update(sourceImport).set({ ownerLeftAt: null }).where(eq(sourceImport.id, row.id))
  }
  return { settings, row }
}

export async function readImport(actor: GleanImportActor): Promise<GleanImportRow | null> {
  const [row] = await db.select().from(sourceImport).where(ownImport(actor))
  return row ?? null
}

export async function readLatestRun(
  importId: string,
  executor: DbOrTx = db
): Promise<GleanImportRunRow | null> {
  const [row] = await executor
    .select(runColumns)
    .from(sourceImportRun)
    .where(eq(sourceImportRun.importId, importId))
    .orderBy(desc(sourceImportRun.createdAt), desc(sourceImportRun.id))
    .limit(1)
  return row ?? null
}

const isTicked = and(eq(sourceImportItem.selected, true), itemLive)

/**
 * Not brought at the last attempt, for whatever reason. An admin who confirms one again has seen it
 * listed, and what kept it out may be gone: nobody else would have it tried again.
 */
const itemLeftOut = or(inArray(sourceImportItem.status, ['skipped', 'failed']), itemMayBeRetried)

/** The items a retry is for: the named ones, or all that may do better now. */
const toRetry = (itemIds: string[] | undefined) =>
  itemIds
    ? and(
        inArray(sourceImportItem.id, itemIds),
        eq(sourceImportItem.selected, true),
        itemMayBeRetried
      )
    : itemRetryable

/** Makes these items due again at the version that was already dealt with. */
async function reopen(
  tx: DbTransaction,
  importId: string,
  wanted: SQL | undefined,
  now: Date
): Promise<void> {
  await tx
    .update(sourceImportItem)
    .set({ handledVersionKey: null, attempts: 0, updatedAt: now })
    .where(and(eq(sourceImportItem.importId, importId), wanted))
}

/** Whether the item is one the admin confirmed when they started this run. */
export const isConfirmed = ({ runId }: Pick<GleanRunLease, 'runId'>) =>
  sql<boolean>`${sourceImportItem.id} IN (SELECT jsonb_array_elements_text(${sourceImportRun.confirmedItemIds}) FROM ${sourceImportRun} WHERE ${sourceImportRun.id} = ${runId})`

/**
 * An item the run still has to deal with. A person's follows their ticks as they change. The
 * organization's follows what its admin confirmed and nothing ticked or found since.
 */
export function itemDue(held: RunInImport): SQL | undefined {
  if (held.person.scope !== 'organization') return itemPending
  return and(isConfirmed(held), itemStillDue(held))
}

/**
 * The same of an item taken from the queue a moment ago. It is not looked for again among those
 * confirmed, which never change and can be thousands.
 */
export function itemStillDue(held: RunInImport): SQL | undefined {
  if (held.person.scope !== 'organization') return itemPending
  return and(
    itemLive,
    sql`${sourceImportItem.handledVersionKey} IS DISTINCT FROM ${sourceImportItem.versionKey}`
  )
}

/**
 * What the organization's import forgets of an item as soon as Glean does not list it: whose it was
 * and where it led. It may only have been hidden, and other admins read the record. Its title stays.
 */
export const UNLISTED_VALUES = { ownerEmail: null, sourceUrl: null }

/** What is recorded of an item Glean no longer has. */
export function goneValues({ person }: GleanRunLease, now: Date) {
  const forgotten = person.scope === 'organization' ? UNLISTED_VALUES : {}
  return { ...forgotten, goneAt: now, updatedAt: now }
}

/** The IDs of an import's items as one JSON value, which the database puts together itself. */
const idsOf = (tx: DbTransaction, importId: string, wanted: SQL | undefined) =>
  sql`(${tx
    .select({ ids: sql`coalesce(jsonb_agg(${sourceImportItem.id}), '[]'::jsonb)` })
    .from(sourceImportItem)
    .where(and(eq(sourceImportItem.importId, importId), wanted))})`

/** Whether they are an admin. In a transaction their role then stays as it is until it ends. */
const isAdmin = async (
  organizationId: string,
  userId: string | null,
  tx?: DbTransaction
): Promise<boolean> =>
  userId !== null &&
  isOrgAdminRole(
    await readOrganizationRole(userId, organizationId, {
      executor: tx ?? db,
      lock: tx && 'share',
    })
  )

/**
 * Ends the organization's unfinished run if whoever started it is no longer an admin, so that it
 * does not keep another admin from starting one. Roles cannot change while it is decided. It locks
 * the run and not the import, which its worker takes in that order.
 */
async function endRunWithoutAdmin(actor: GleanImportActor): Promise<void> {
  const { organizationId } = actor
  const [seen] = await db
    .select({ id: sourceImportRun.id, startedBy: sourceImportRun.startedBy })
    .from(sourceImportRun)
    .innerJoin(sourceImport, eq(sourceImport.id, sourceImportRun.importId))
    .where(and(ownImport(actor), runUnfinished))
  if (!seen || (await isAdmin(organizationId, seen.startedBy))) return
  await db.transaction(async (tx) => {
    const settings = await holdSettings(tx, organizationId)
    if (!settings) return
    await acquireSharedOrganizationMutationLock(tx, organizationId)
    if (await isAdmin(organizationId, seen.startedBy, tx)) return
    const [run] = await tx
      .select({
        id: sourceImportRun.id,
        importId: sourceImportRun.importId,
        trigger: sourceImportRun.trigger,
      })
      .from(sourceImportRun)
      .where(and(eq(sourceImportRun.id, seen.id), runUnfinished))
      .for('update')
    if (!run) return
    const trigger = run.trigger as GleanImportRunTrigger
    await endRun(
      tx,
      { runId: run.id, importId: run.importId, trigger, person: actor },
      'not_an_admin',
      { settings, now: new Date() }
    )
  })
}

/**
 * The last time the organization's import looked through Glean, which each of its runs does. An admin
 * can confirm the listing only if it got to its end: one that was cut short has changed the items too.
 */
export async function readLastListing(
  importId: string,
  executor: DbOrTx = db
): Promise<{ listingRunId: string | null; error: string | null }> {
  const last = await readLatestRun(importId, executor)
  return {
    listingRunId: last?.status === 'completed' ? last.id : null,
    error: last?.error ?? null,
  }
}

interface StartOptions {
  /** What a retry is for; everything that may do better now, unless given. */
  itemIds?: string[]
  /** Ticks to save with the start, so that nothing is changed unless it starts. */
  items?: GleanItemTick[]
  /** The run whose listing was looked at; the start is refused once there is a later one. */
  listingRunId?: string
  now?: Date
}

/**
 * Starts a run of the actor's import, or answers with the one already going if that does what is
 * asked: any but a retry lists, and one that brings what is ticked is as good as another. A retry is
 * of items that run may be past, and an import of the organization's is of what was just confirmed, so either
 * is refused while a run is going.
 */
export async function startRun(
  actor: GleanImportActor,
  trigger: GleanImportRunTrigger,
  { itemIds, items = [], listingRunId, now = new Date() }: StartOptions = {}
): Promise<{ run: GleanImportRunRow; started: boolean }> {
  const ofOrganization = actor.scope === 'organization'
  if (ofOrganization) await endRunWithoutAdmin(actor)
  return db.transaction(async (tx) => {
    const { settings, row } = await lockImport(tx, actor, now)
    if (trigger === 'scheduled') {
      /** Found due before this lock: turned off since, or another sweep has started it. */
      const due = row.keepImporting && row.nextRunAt !== null && row.nextRunAt <= now
      if (!due) throw new OrchestrationError('conflict', 'No scheduled import is due')
    }
    const [unfinished] = await tx
      .select(runColumns)
      .from(sourceImportRun)
      .where(and(eq(sourceImportRun.importId, row.id), runUnfinished))
    const confirms = ofOrganization && trigger === 'manual'
    if (unfinished) {
      const doesWhatIsAsked =
        (trigger === 'preview' && unfinished.trigger !== 'retry') ||
        trigger === 'scheduled' ||
        (trigger === 'manual' && !confirms && ['manual', 'scheduled'].includes(unfinished.trigger))
      if (doesWhatIsAsked) return { run: unfinished, started: false }
      throw new OrchestrationError('conflict', 'An import is already under way')
    }
    if (listingRunId !== undefined) {
      const latest = await readLastListing(row.id, tx)
      if (latest.listingRunId !== listingRunId) {
        throw new OrchestrationError('conflict', 'Glean has been looked at again since')
      }
    }
    await tickItems(tx, row.id, items, now)
    /** Nothing the listing did not have: the admin was not shown it. */
    const confirmed = and(
      isTicked,
      listingRunId === undefined ? undefined : eq(sourceImportItem.lastSeenRunId, listingRunId)
    )
    if (trigger === 'retry') await reopen(tx, row.id, toRetry(itemIds), now)
    else if (confirms) await reopen(tx, row.id, and(confirmed, itemLeftOut), now)
    if (trigger === 'scheduled') {
      // Moved on before the run, so that one which fails cannot come due again at once.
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
        startedBy: trigger === 'scheduled' ? null : actor.userId,
        progress: itemIds ? { retryIds: itemIds } : {},
        confirmedItemIds: confirms ? idsOf(tx, row.id, confirmed) : null,
        heartbeatAt: now,
        createdAt: now,
      })
      .returning(runColumns)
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
    const [found] = await tx
      .select({
        organizationId: sourceImport.organizationId,
        scope: sourceImport.scope,
        userId: sourceImport.userId,
        startedBy: sourceImportRun.startedBy,
      })
      .from(sourceImportRun)
      .innerJoin(sourceImport, eq(sourceImport.id, sourceImportRun.importId))
      .where(and(eq(sourceImportRun.id, runId), eq(sourceImport.source, IMPORT_SOURCE)))
    const settings = found && (await holdSettings(tx, found.organizationId))
    if (!settings?.enabled) return null
    const { organizationId } = found
    const ofOrganization = found.scope === 'organization'
    const userId = ofOrganization ? found.startedBy : found.userId
    // Waits for a role change under way, so a role just given back counts.
    if (ofOrganization) await acquireSharedOrganizationMutationLock(tx, organizationId)
    const mayRun = !ofOrganization || (await isAdmin(organizationId, userId, tx))
    const [run] = await tx
      .select({
        importId: sourceImportRun.importId,
        trigger: sourceImportRun.trigger,
        status: sourceImportRun.status,
        lease: sourceImportRun.lease,
        progress: sourceImportRun.progress,
        heartbeatAt: sourceImportRun.heartbeatAt,
        startedAt: sourceImportRun.startedAt,
      })
      .from(sourceImportRun)
      .where(eq(sourceImportRun.id, runId))
      .for('update')
    if (!run) return null
    const abandoned =
      run.status === 'running' && now.getTime() - run.heartbeatAt.getTime() > RUN_STALE_AFTER_MS
    if (run.status !== 'queued' && !abandoned) return null
    const progress = readProgress(run.progress)
    if (progress.resumeAt && new Date(progress.resumeAt) > now) return null

    const trigger = run.trigger as GleanImportRunTrigger
    const { importId } = run
    const scope = ofOrganization ? 'organization' : undefined
    const stalled = progress.claims >= MAX_IDLE_CLAIMS
    if (stalled || !mayRun || userId === null) {
      const error = stalled ? 'stalled' : 'not_an_admin'
      await endRun(tx, { runId, importId, trigger, person: { scope } }, error, { settings, now })
      return null
    }
    const person: GleanImportActor = { organizationId, userId, scope }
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
      lease: { runId, importId, lease, person, trigger },
      progress: claimed,
    }
  })
}

interface RunHold {
  /** Members the work has to find as they are, besides the one it acts as. */
  alsoHold?: readonly string[]
  /** For ending a run, or handing it back, which takes no one's authority. */
  letsGo?: boolean
}

/**
 * Holds the memberships the organization's run writes under, of the admin who started it first of
 * all. Several are taken in one order, and with the lock that whoever changes memberships takes.
 */
async function holdAdmin(
  tx: DbTransaction,
  { organizationId, userId }: GleanImportActor,
  alsoHold: readonly string[]
): Promise<void> {
  const userIds = [...new Set([userId, ...alsoHold])]
  if (userIds.length > 1) await acquireSharedOrganizationMutationLock(tx, organizationId)
  const rows = await tx
    .select({ userId: member.userId, role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), inArray(member.userId, userIds)))
    .orderBy(asc(member.userId))
    .for('share')
  const admin = rows.find((row) => row.userId === userId)
  if (!isOrgAdminRole(admin?.role)) throw new GleanAdminLostError()
}

/** Refuses a worker that no longer has the run, and keeps the run its own until commit. */
async function holdRun(
  tx: DbTransaction,
  held: GleanRunLease,
  strength: 'share' | 'update',
  { alsoHold = [], letsGo = false }: RunHold = {}
): Promise<void> {
  if (held.person.scope === 'organization') {
    if (!letsGo) await holdAdmin(tx, held.person, alsoHold)
  } else {
    try {
      await holdRole(tx, held.person, 'member')
    } catch (error) {
      if (error instanceof OrganizationMembershipNotFoundError) throw new GleanRunLostError()
      throw error
    }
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
 * the import off, a takeover, or the person leaving waits for it, and so does an admin's losing the
 * role where the import is the organization's. `update` is for work that saves the run itself.
 */
export async function withRun<T>(
  held: GleanRunLease,
  strength: 'share' | 'update',
  work: (tx: DbTransaction) => Promise<T>,
  hold?: RunHold
): Promise<T> {
  return db.transaction(async (tx) => {
    await holdRun(tx, held, strength, hold)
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
    .set({
      progress: { ...progress, claims: 0 },
      heartbeatAt: new Date(),
      ...values,
    })
    .where(eq(sourceImportRun.id, held.runId))
}

/** What each section of the run has come to, counted from the items themselves. */
async function countRun(
  tx: DbTransaction,
  held: RunInImport,
  progress: GleanRunProgress
): Promise<GleanRunCounts> {
  const settled = eq(sourceImportItem.settledRunId, held.runId)
  /** One found gone keeps what an earlier run had made of it, which is not this one's to count. */
  const settledHere = and(settled, isNull(sourceImportItem.goneAt))
  const rows = await tx
    .select({
      section: sourceImportItem.section,
      found: sql<number>`count(*)::int`,
      selected: tally(
        held.person.scope === 'organization'
          ? and(isConfirmed(held), or(and(settled, itemLive), itemStillDue(held)))
          : eq(sourceImportItem.selected, true)
      ),
      imported: tally(and(settledHere, itemUpToDate)),
      skipped: tally(and(settledHere, eq(sourceImportItem.status, 'skipped'))),
      waiting: tally(and(settledHere, itemWaiting)),
      failed: tally(and(settledHere, itemFailed)),
    })
    .from(sourceImportItem)
    .where(
      and(
        eq(sourceImportItem.importId, held.importId),
        sql`(${sourceImportItem.lastSeenRunId} = ${held.runId} OR ${settled} OR ${itemDue(held)})`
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

/**
 * Saves what the run came to when it was paused or canceled, since counts are saved only now and
 * then while it works. Whoever stops it does not wait for this. A worker that has taken the run
 * over since does its own counting, and once a later run has begun the items tell of that one.
 */
export async function recordLastCounts(held: GleanRunLease): Promise<void> {
  await db.transaction(async (tx) => {
    const ours = and(
      eq(sourceImportRun.id, held.runId),
      eq(sourceImportRun.lease, held.lease),
      notInArray(sourceImportRun.status, ['running', 'completed', 'failed'])
    )
    const [run] = await tx
      .select({ progress: sourceImportRun.progress })
      .from(sourceImportRun)
      .where(ours)
      .for('update')
    if (!run) return
    // Keeps a later run from starting meanwhile.
    await lockImportRow(tx, held.importId)
    if ((await readLatestRun(held.importId, tx))?.id !== held.runId) return
    const counts = await countRun(tx, held, readProgress(run.progress))
    await tx.update(sourceImportRun).set({ counts }).where(eq(sourceImportRun.id, held.runId))
  })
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
    { letsGo: true }
  )
}

/** What an import has brought so far, for the overviews that do not read the items. */
async function totalsOf(tx: DbTransaction, importId: string) {
  const [totals] = await tx
    .select({ importedCount: tally(itemHasObject), failedCount: tally(itemFailed) })
    .from(sourceImportItem)
    .where(eq(sourceImportItem.importId, importId))
  return totals
}

/** The same of a person's. Anything at all makes them someone who has imported. */
async function totalsOfPerson(tx: DbTransaction, importId: string, now: Date, finished = false) {
  const totals = await totalsOf(tx, importId)
  if (!finished && totals.importedCount === 0) return totals
  const { firstImportedAt } = sourceImport
  return {
    ...totals,
    firstImportedAt: sql`coalesce(${firstImportedAt}, ${sql.param(now, firstImportedAt)})`,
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
  run: RunInImport & Pick<GleanRunLease, 'trigger'>,
  error: GleanRunError | null,
  {
    settings,
    now,
    finished = false,
  }: { settings: GleanImportSettingsRow; now: Date; finished?: boolean }
): Promise<void> {
  const ofRun = eq(sourceImportRun.id, run.runId)
  const [{ progress }] = await tx
    .update(sourceImportRun)
    .set({ status: error ? 'failed' : 'completed', error, heartbeatAt: now, completedAt: now })
    .where(ofRun)
    .returning({ progress: sourceImportRun.progress })
  if (!finished) {
    /** With the end itself, since whoever watches the run looks no further once it has ended. */
    const counts = await countRun(tx, run, readProgress(progress))
    await tx.update(sourceImportRun).set({ counts }).where(ofRun)
  }
  if (run.person.scope === 'organization') {
    if (run.trigger === 'preview') return
    // Nobody is reminded of it, and only an admin starts the next one.
    await tx
      .update(sourceImport)
      .set({
        ...(await totalsOf(tx, run.importId)),
        ...(finished && { lastRunCompletedAt: now }),
        updatedAt: now,
      })
      .where(eq(sourceImport.id, run.importId))
    return
  }
  const signIn = error === 'not_signed_in' || error === 'needs_reauth'
  if (run.trigger === 'preview' && !signIn) return
  const row = await lockImportRow(tx, run.importId)
  const lost = signIn ? { signInLostAt: row.signInLostAt ?? now } : {}
  if (run.trigger === 'preview') {
    await tx.update(sourceImport).set(lost).where(eq(sourceImport.id, run.importId))
    return
  }
  const totals = await totalsOfPerson(tx, run.importId, now, finished)
  /** After a lost sign-in it is tried again the same day, so reconnecting is all there is to do. */
  const next = nextRunAfter(now, signIn ? SIGN_IN_RECHECK_MINUTES : settings.syncIntervalMinutes)
  // A retry lists nothing, so it does not put off a scheduled run that is due sooner.
  const isDueSooner = run.trigger === 'retry' && row.nextRunAt !== null && row.nextRunAt < next
  const nextRunAt = isDueSooner ? row.nextRunAt : next
  await tx
    .update(sourceImport)
    .set({
      ...lost,
      ...(finished && { lastRunCompletedAt: now }),
      ...totals,
      nextRunAt: row.keepImporting ? nextRunAt : null,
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
    await holdRun(tx, held, 'update', { letsGo: true })
    await end(tx, settings)
  })
}

/** Ends a run that did what it could. One that could not list everything ends as failed. */
export async function finishRun(held: GleanRunLease, progress: GleanRunProgress): Promise<void> {
  await endHeldRun(held, async (tx, settings) => {
    await saveProgressInTx(tx, held, progress, { counts: await countRun(tx, held, progress) })
    const error = progress.unlisted.length > 0 ? 'glean_unavailable' : null
    await endRun(tx, held, error, {
      settings,
      now: new Date(),
      finished: true,
    })
  })
}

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
  person: GleanImportActor,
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
  await lockImportRow(tx, importId)
  await tx
    .update(sourceImport)
    .set({ ...(await totalsOfPerson(tx, importId, now)), updatedAt: now })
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
    await holdRun(tx, held, 'update', { letsGo: true })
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
