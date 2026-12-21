import { sourceImport, sourceImportItem } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { describeError } from '@sim/utils/errors'
import { eq } from 'drizzle-orm'
import {
  maybeNotifyStorageLimitForBillingContext,
  resolveStorageBillingContext,
} from '@/lib/billing/storage'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { createConcurrencyLimit } from '@/lib/core/utils/concurrency'
import type { DbTransaction } from '@/lib/db/types'
import { gleanFailureFields } from '@/lib/glean/errors'
import { askedToImport } from '@/lib/glean/import/conditions'
import {
  endCheckedListing,
  readUnlisted,
  recordChecked,
  recordPage,
  restartListing,
} from '@/lib/glean/import/discovery'
import { ensureFolders, GLEAN_LANDINGS } from '@/lib/glean/import/folders'
import { importItem, putOff, readQueue, refOf } from '@/lib/glean/import/items'
import type { GleanKindImport, GleanRemoteKind } from '@/lib/glean/import/kinds'
import type { GleanImportSection, GleanRunError, GleanWaitReason } from '@/lib/glean/import/ledger'
import {
  type GleanListing,
  type GleanRunProgress,
  newListing,
  readDiscoveryState,
  withJob,
} from '@/lib/glean/import/progress'
import { readMissingSince, readTakeOuts, removeRemotely } from '@/lib/glean/import/remote'
import {
  claimRun,
  failRun,
  finishRun,
  GleanAdminLostError,
  type GleanRunLease,
  GleanRunLostError,
  handBackRun,
  lockImportRow,
  readImport,
  recordLastCounts,
  saveCounts,
  saveProgressInTx,
  stopForRegistration,
  withRun,
} from '@/lib/glean/import/runs'
import {
  GleanPermissionError,
  GleanRegistrationError,
  GleanRunStoppedError,
  GleanSignInChangedError,
  GleanSignInError,
  gleanTrouble,
  isSignInLost,
  type OpenGlean,
} from '@/lib/glean/import/source'
import { readTickedIds } from '@/lib/glean/import/ticking'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import type { GleanCapabilities, GleanItemKind, GleanSession } from '@/lib/glean/types'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { notifyFileListChanged } from '@/lib/realtime/notify'
import { findMemberWorkspace } from '@/lib/workspaces/member-workspaces/find'

const logger = createLogger('GleanImportRun')

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** How long one worker works on a run before handing it to the next. */
const RUN_SLICE_MS = 10 * MINUTE_MS
/** How long a run stops each time Glean, or Sim, is in trouble. After the last it goes on without. */
const WAITS_MS = [2, 5, 15, 30].map((minutes) => minutes * MINUTE_MS)

const BATCH_SIZE = 12
const PUT_OFF_BATCH_SIZE = 500
/** Items of one person's read and written at once. */
const ITEM_CONCURRENCY = 3
const KIND_CONCURRENCY = 2
/** Items in a row Glean would not give before the run stops for a while. */
const MAX_WAITS_IN_A_ROW = 3
/** Removals a store may fail to answer before the others are left for the next run. */
const MAX_UNANSWERED_REMOVALS = 3
const COUNTS_EVERY_MS = 5_000

/** Times a listing may begin again because Glean no longer knew the cursor it had given. */
const MAX_LISTING_RESTARTS = 3
/** A scheduled run asks for what changed since the last listing, less this much for safety. */
const SINCE_OVERLAP_MS = DAY_MS
/** And lists everything this often, which is the only way to see what was deleted in Glean. */
const FULL_LISTING_EVERY_MS = 7 * DAY_MS

/** What a worker does with its run once it stops working on it. */
export type SliceResult =
  /** Another worker should take it up, at once or not before `resumeAt`. */
  { next: 'continue'; resumeAt?: Date } | { next: 'nothing' }

/** The time is up, or Glean has to be left alone for a while. */
class SliceOverError extends Error {
  constructor(readonly resumeAt?: Date) {
    super('The worker’s time with the run is over')
    this.name = 'SliceOverError'
  }
}

class KindWait extends Error {
  constructor(readonly resumeAt: Date) {
    super('This type can resume later')
  }
}

function nextWait(waits: number): Date | undefined {
  if (waits < WAITS_MS.length) return new Date(Date.now() + WAITS_MS[waits])
}

/** Says once for a batch that storage is running out, which writing a file leaves to its caller. */
async function warnOfStorageLimit(workspaceId: string): Promise<void> {
  try {
    await maybeNotifyStorageLimitForBillingContext(await resolveStorageBillingContext(workspaceId))
  } catch (error) {
    logger.warn('The storage limit was not checked', { workspaceId, error: describeError(error) })
  }
}

/** One worker's work on a run, with its progress as last saved. */
class Slice {
  private countAgainAt = 0

  constructor(
    private readonly held: GleanRunLease,
    public progress: GleanRunProgress,
    private readonly session: GleanSession,
    private readonly capabilities: GleanCapabilities,
    private readonly endsAt: number,
    private readonly signal: AbortSignal
  ) {}

  private readonly serial = createConcurrencyLimit(1)
  private readonly itemSlot = createConcurrencyLimit(ITEM_CONCURRENCY)
  private failure?: { error: unknown }

  private stop(error: unknown): never {
    this.failure ??= { error }
    throw this.failure.error
  }

  async work(): Promise<void> {
    const { kinds, organizationKinds } = gleanImportWiring
    const imports = this.held.person.scope === 'organization' ? organizationKinds : kinds
    this.progress = { ...this.progress, waits: 0 }
    await mapWithConcurrency(imports, KIND_CONCURRENCY, async (entry) => {
      if (this.progress.done.includes(entry.kind)) return
      const due = this.progress.jobs[entry.kind]?.resumeAt
      if (due && Date.parse(due) > Date.now()) return
      try {
        this.checkTime()
        await this.processKind(entry)
      } catch (error) {
        if (error instanceof SliceOverError && !error.resumeAt) throw error
        this.stop(error)
      }
    }).catch((error) => {
      throw this.failure?.error ?? error
    })
    const pending = imports.flatMap(({ kind }) => {
      const due = this.progress.jobs[kind]?.resumeAt
      return due ? [Date.parse(due)] : []
    })
    if (pending.length) throw new SliceOverError(new Date(Math.min(...pending)))
  }

  private async processKind(kindImport: GleanKindImport): Promise<void> {
    const { kind } = kindImport
    const context = { runId: this.held.runId, trigger: this.held.trigger, kind }
    const started = Date.now()
    let stage = 'availability'
    let failed = false
    logger.info('Glean import type started', { ...context, waits: this.waits(kind) })
    try {
      const { organizationId, userId, scope } = this.held.person
      const available = await kindImport.isAvailable(organizationId, userId)
      const readable = this.capabilities.readable[kind].ok
      if (available && !readable && scope === 'organization') throw new GleanPermissionError()
      if (available && readable) {
        if (this.held.trigger !== 'retry' && !this.progress.jobs[kind]?.listed) {
          stage = 'discovery'
          await this.list(kind)
        }
        if (this.held.trigger !== 'preview') {
          if ('remote' in kindImport) {
            stage = 'removal'
            await this.takeOut(kindImport)
          }
          stage = 'import'
          await this.bring(kindImport)
        }
      } else stage = 'skipped'
    } catch (error) {
      if (this.failure) throw this.failure.error
      if (error instanceof GleanRunStoppedError || error instanceof SliceOverError) throw error
      if (this.signal.aborted) throw new SliceOverError()
      if (isSignInLost(error)) throw new GleanSignInError('needs_reauth')
      if (error instanceof KindWait) {
        logger.warn('Glean import type deferred', {
          ...context,
          stage,
          waits: this.waits(kind),
          resumeAt: error.resumeAt.toISOString(),
          elapsedMs: Date.now() - started,
        })
        return
      }
      logger.error('Glean import type failed', { ...context, stage, ...gleanFailureFields(error) })
      failed = true
    }
    await this.save((progress) => {
      const jobs = { ...progress.jobs }
      delete jobs[kind]
      const unlisted =
        failed && !progress.unlisted.includes(kind)
          ? [...progress.unlisted, kind]
          : progress.unlisted
      return { ...progress, jobs, unlisted, done: [...progress.done, kind] }
    })
    logger.info('Glean import type finished', {
      ...context,
      stage,
      incomplete: this.progress.unlisted.includes(kind),
      elapsedMs: Date.now() - started,
    })
  }

  /** Read the latest snapshot inside the gate. A failed commit stops every writer on this lease. */
  private async checkpoint(
    update: (progress: GleanRunProgress) => Promise<GleanRunProgress>
  ): Promise<void> {
    await this.serial(async () => {
      // Commit work already in flight even if the slice expired during a request.
      if (this.failure) throw this.failure.error
      try {
        this.progress = await update(this.progress)
      } catch (error) {
        this.stop(error)
      }
    })
  }

  private async save(
    change: (progress: GleanRunProgress) => GleanRunProgress = (p) => p
  ): Promise<void> {
    await this.checkpoint(async (progress) => {
      const next = change(progress)
      await withRun(this.held, 'update', (tx) => saveProgressInTx(tx, this.held, next))
      return next
    })
  }

  private checkTime(): void {
    if (this.failure) throw this.failure.error
    if (this.signal.aborted || Date.now() >= this.endsAt) throw new SliceOverError()
  }

  private waits(kind: GleanItemKind): number {
    return this.progress.jobs[kind]?.waits ?? 0
  }

  private async waitAWhile(kind: GleanItemKind, shared = false): Promise<void> {
    const waits = this.waits(kind)
    const resumeAt = nextWait(waits)
    if (!resumeAt) return
    await this.save((p) => withJob(p, kind, { waits: waits + 1, resumeAt: resumeAt.toISOString() }))
    if (shared) {
      logger.warn('Glean import throttled', {
        runId: this.held.runId,
        kind,
        waits: waits + 1,
        resumeAt: resumeAt.toISOString(),
      })
      this.stop(new SliceOverError(resumeAt))
    }
    throw new KindWait(resumeAt)
  }

  private mapItems<T, R>(rows: T[], work: (row: T) => Promise<R>) {
    return mapWithConcurrency(rows, ITEM_CONCURRENCY, (row) =>
      this.itemSlot(async () => {
        // The slice budget admits whole batches. A slow queue lookup must still make progress.
        if (this.failure) throw this.failure.error
        if (this.signal.aborted) throw new SliceOverError()
        try {
          return await work(row)
        } catch (error) {
          if (error instanceof GleanRunStoppedError) this.stop(error)
          if (isSignInLost(error)) this.stop(new GleanSignInError('needs_reauth'))
          throw error
        }
      })
    )
  }

  private async startListing(kind: GleanItemKind): Promise<GleanListing> {
    const now = new Date()
    const listing = newListing(kind, now)
    if (this.held.trigger !== 'scheduled') return listing
    const row = await readImport(this.held.person)
    const before = readDiscoveryState(row?.discoveryState ?? {})[kind]
    if (!before?.fullyListedAt) return listing
    if (now.getTime() - new Date(before.fullyListedAt).getTime() >= FULL_LISTING_EVERY_MS) {
      return listing
    }
    const since = new Date(new Date(before.listedAt).getTime() - SINCE_OVERLAP_MS)
    return { ...listing, since: since.toISOString() }
  }

  private async list(kind: GleanItemKind): Promise<void> {
    if (!this.progress.jobs[kind]?.listing) {
      const listing = await this.startListing(kind)
      await this.save((p) => withJob(p, kind, { listing }))
    }
    for (;;) {
      this.checkTime()
      const listing = this.progress.jobs[kind]?.listing
      if (!listing) return
      if (listing.check) {
        await this.checkUnlisted(listing, listing.check)
        continue
      }
      let page: Awaited<ReturnType<GleanSession['discover']>>
      try {
        page = await this.session.discover(kind, {
          cursor: listing.cursor,
          since: listing.since ? new Date(listing.since) : undefined,
          ticked: () => readTickedIds(this.held.importId, kind),
        })
      } catch (error) {
        if (this.signal.aborted) throw new SliceOverError()
        const { reason, refused, lasting } = gleanTrouble(error)
        logger.warn('Glean could not be listed', {
          runId: this.held.runId,
          kind,
          reason,
          trigger: this.held.trigger,
          waits: this.waits(kind),
          restarts: listing.restarts,
          unopened: listing.unopened,
          hasCursor: listing.cursor !== undefined,
          ...gleanFailureFields(error),
        })
        /**
         * Glean forgets a cursor in time, as a run that was paused for long finds out. It may not say
         * so: the page can come back empty, which is also how it looks while Glean is in trouble.
         */
        const mayBeForgotten =
          refused ||
          (lasting && listing.restarts === 0) ||
          (this.waits(kind) > 1 && reason !== 'rate_limited')
        if (
          mayBeForgotten &&
          listing.cursor !== undefined &&
          listing.restarts < MAX_LISTING_RESTARTS
        ) {
          await this.checkpoint((p) => restartListing(this.held, p, listing))
          continue
        }
        // Interactive listings expose partial results now. Scheduled syncs can retry in the background.
        if (!refused && !lasting) {
          if (reason === 'rate_limited') await this.waitAWhile(kind, true)
          else if (this.held.trigger === 'scheduled' || this.held.person.scope === 'organization')
            await this.waitAWhile(kind)
        }
        await this.save((p) => ({
          ...withJob(p, kind, { listing: undefined, listed: true, waits: 0, resumeAt: undefined }),
          unlisted: [...p.unlisted, kind],
        }))
        return
      }
      await this.checkpoint((p) => recordPage(this.held, p, listing, page))
      await this.count()
    }
  }

  /**
   * Asks Glean about the next items a whole listing did not have. Only its word makes one gone. One
   * it does not answer for is left as it is, and so is the rest once it answers for none.
   */
  private async checkUnlisted(
    listing: GleanListing,
    { unproven }: NonNullable<GleanListing['check']>
  ): Promise<void> {
    const rows = await readUnlisted(this.held, listing, BATCH_SIZE)
    if (rows.length === 0) {
      await this.checkpoint((p) => endCheckedListing(this.held, p, listing))
      return
    }
    const answers = await this.mapItems(rows, async (row) => {
      try {
        return { id: row.id, status: (await this.session.read(refOf(row))).status }
      } catch (error) {
        const { reason } = gleanTrouble(error)
        logger.warn('Glean did not say if an item is gone', {
          runId: this.held.runId,
          kind: listing.kind,
          itemId: row.id,
          reason,
          ...gleanFailureFields(error),
        })
        return { id: row.id, status: 'unanswered' as const }
      }
    })
    // Stopped while asking, which says nothing of the items: the next worker asks again.
    if (this.signal.aborted) throw new SliceOverError()
    const having = (wanted: (typeof answers)[number]['status']) =>
      answers.filter(({ status }) => status === wanted).map(({ id }) => id)
    const unanswered = having('unanswered').length
    const check = { afterId: rows[rows.length - 1].id, unproven: unproven || unanswered > 0 }
    await this.checkpoint((p) =>
      recordChecked(
        this.held,
        p,
        listing,
        { goneIds: having('gone'), presentIds: having('ok') },
        check
      )
    )
    // Not waited on, or a few it never answers for would hold up the import each time.
    if (unanswered === rows.length) {
      await this.checkpoint((p) => endCheckedListing(this.held, p, { ...listing, check }))
    }
    await this.count()
  }

  /** Imports what is due of a kind, going round again for what was left unfinished. */
  private async bring(kindImport: GleanKindImport): Promise<void> {
    const { kind, isAvailable } = kindImport
    const { organizationId, userId } = this.held.person
    const { inWorkspace } = GLEAN_LANDINGS[kind]
    const workspaceId = inWorkspace ? await findMemberWorkspace(this.held.person) : null
    if (inWorkspace && workspaceId === null) {
      await this.putOffRest(kind, 'no_personal_workspace')
      return
    }
    const isWithoutFiles = async () =>
      workspaceId !== null &&
      (await isWorkspaceCapabilityWithheld(this.held.person.userId, workspaceId, 'files.use', {
        grants: true,
        organizationId,
      }))
    let waitsInARow = 0
    for (let afterId = '', unfinished = 0; ;) {
      this.checkTime()
      // Turned off since: what is left stays due, for when it is turned on again.
      if (!(await isAvailable(organizationId, userId))) return
      if (await isWithoutFiles()) {
        await this.putOffRest(kind, 'files_off')
        return
      }
      const rows = await readQueue(this.held, this.progress, kind, { afterId, limit: BATCH_SIZE })
      if (rows.length === 0) {
        if (unfinished === 0) return
        // Sim may be the one in trouble, so each time round is given longer to pass.
        await this.waitAWhile(kind)
        afterId = ''
        unfinished = 0
        continue
      }
      afterId = rows[rows.length - 1].id
      const sections = new Set(rows.map((row) => row.section as GleanImportSection))
      const destinations =
        workspaceId === null ? {} : await ensureFolders(this.held, workspaceId, sections)
      const attempts = await this.mapItems(rows, (row) =>
        importItem(this.held, this.session, kindImport, row, destinations, this.signal)
      )
      unfinished += attempts.filter((attempt) => attempt === 'unfinished').length
      for (const attempt of attempts)
        waitsInARow = attempt === 'waiting' || attempt === 'rate_limited' ? waitsInARow + 1 : 0
      const settled = attempts.includes('settled')
      if (settled && this.waits(kind)) await this.save((p) => withJob(p, kind, { waits: 0 }))
      if (!(await this.count())) await this.save()
      if (settled && workspaceId !== null) {
        await notifyFileListChanged({ entityType: 'workspace', entityId: workspaceId })
        await warnOfStorageLimit(workspaceId)
      }
      if (waitsInARow >= MAX_WAITS_IN_A_ROW) {
        await this.waitAWhile(kind, attempts.includes('rate_limited'))
        await this.putOffRest(
          kind,
          'remote' in kindImport ? kindImport.remote.unavailable : 'glean_unavailable'
        )
        return
      }
    }
  }

  /**
   * Takes out of a store what Glean no longer has, before anything new goes in. While the store is
   * in trouble the rest is left for the next run: each call can take long to fail, and what is
   * still to be brought would never get its turn.
   */
  private async takeOut(kindImport: GleanRemoteKind): Promise<void> {
    const { kind } = kindImport
    const missingSince = await readMissingSince(this.held, kind)
    for (let afterId = '', unanswered = 0; unanswered < MAX_UNANSWERED_REMOVALS;) {
      this.checkTime()
      const page = { afterId, limit: MAX_UNANSWERED_REMOVALS }
      const rows = await readTakeOuts(this.held, kind, missingSince, page)
      if (rows.length === 0) return
      const attempts = await this.mapItems(rows, (row) =>
        removeRemotely(this.held, kindImport, missingSince, row, this.signal)
      )
      unanswered += attempts.filter((attempt) => attempt === 'waiting').length
      await this.save()
      afterId = rows[rows.length - 1].id
    }
  }

  /** Leaves everything still due of a kind to a later run, saying why. */
  private async putOffRest(kind: GleanItemKind, reason: GleanWaitReason): Promise<void> {
    for (let afterId = ''; ;) {
      this.checkTime()
      const rows = await readQueue(this.held, this.progress, kind, {
        afterId,
        limit: PUT_OFF_BATCH_SIZE,
      })
      if (rows.length === 0) return
      await putOff(this.held, rows, reason)
      await this.save()
      afterId = rows[rows.length - 1].id
    }
  }

  /**
   * Saves the counts the person watches along with the progress, unless it did so a moment ago:
   * counting reads all of their items, so the longer it takes the less often it is done.
   */
  private async count(): Promise<boolean> {
    const startedAt = Date.now()
    if (startedAt < this.countAgainAt) return false
    await this.checkpoint(async (progress) => {
      if (startedAt >= this.countAgainAt) {
        await saveCounts(this.held, progress)
        const tookMs = Date.now() - startedAt
        this.countAgainAt = Date.now() + Math.max(COUNTS_EVERY_MS, tookMs * 20)
      }
      return progress
    })
    return true
  }
}

/**
 * Forgets what was only looked at in another Glean, so that a first look at the wrong one is not the
 * last. Answers whether it could: not once an import was asked for, or a listing of this run is under
 * way. The import is locked.
 */
async function startOver(
  tx: DbTransaction,
  { importId, trigger }: GleanRunLease,
  { done, jobs }: GleanRunProgress
): Promise<boolean> {
  if (trigger !== 'preview' || done.length > 0 || Object.keys(jobs).length > 0) return false
  const [{ asked }] = await tx
    .select({ asked: askedToImport })
    .from(sourceImport)
    .where(eq(sourceImport.id, importId))
  if (asked) return false
  await tx.delete(sourceImportItem).where(eq(sourceImportItem.importId, importId))
  await tx.update(sourceImport).set({ discoveryState: {} }).where(eq(sourceImport.id, importId))
  return true
}

/**
 * Notes where the items come from before any is listed, and answers why it must not be read if so.
 * Items are only ever compared with the Glean they were listed from: any other would make every one
 * look gone. That is the address and, for a person, their own account there, which another company's
 * Glean can know by the same email.
 */
async function recordSignIn(
  held: GleanRunLease,
  progress: GleanRunProgress,
  host: string,
  capabilities: GleanCapabilities
): Promise<GleanRunError | null> {
  return withRun(held, 'share', async (tx) => {
    const row = await lockImportRow(tx, held.importId)
    const now = new Date()
    if (
      row.externalHost !== null &&
      row.externalHost !== host &&
      !(await startOver(tx, held, progress))
    ) {
      return 'different_glean_host'
    }
    if (held.person.scope === 'organization') {
      await tx
        .update(sourceImport)
        .set({ externalHost: host, updatedAt: now })
        .where(eq(sourceImport.id, held.importId))
      return null
    }
    const { gleanPersonId: externalAccountId } = capabilities.person
    if (
      row.externalAccountId !== null &&
      row.externalAccountId !== externalAccountId &&
      !(await startOver(tx, held, progress))
    ) {
      return 'different_glean_person'
    }
    await tx
      .update(sourceImport)
      .set({
        externalAccountId,
        externalHost: host,
        capabilities,
        connectedAt: row.connectedAt ?? now,
        signInLostAt: null,
        updatedAt: now,
      })
      .where(eq(sourceImport.id, held.importId))
    return null
  })
}

async function workOn(
  held: GleanRunLease,
  progress: GleanRunProgress,
  budgetMs: number,
  signal: AbortSignal
): Promise<SliceResult> {
  let slice: Slice | undefined
  let glean: OpenGlean | undefined
  const handBack = async (resumeAt?: Date): Promise<SliceResult> => {
    await handBackRun(held, slice?.progress ?? progress, resumeAt)
    return { next: 'continue', resumeAt }
  }
  const fail = async (error: GleanRunError): Promise<SliceResult> => {
    await failRun(held, error)
    return { next: 'nothing' }
  }
  try {
    // Nobody can reach the import to stop it while Sim Search is off, so it stops by itself.
    const { organizationId } = held.person
    if (!(await isKnowledgeMemberAccessAvailable({ organizationId }))) {
      return await fail('search_off')
    }
    glean = await gleanImportWiring.source.open(held.person, signal)
    const { session } = glean
    // Listed as a person's, the organization's would show every admin that person's unlisted links.
    if (session.scope !== (held.person.scope ?? 'person')) {
      throw new Error("Glean was opened for someone else's import")
    }
    const capabilities = await session.probe()
    const refused = await recordSignIn(held, progress, glean.host, capabilities)
    if (refused) return await fail(refused)
    slice = new Slice(held, progress, session, capabilities, Date.now() + budgetMs, signal)
    await slice.work()
    await finishRun(held, slice.progress)
    return { next: 'nothing' }
  } catch (error) {
    if (error instanceof GleanRunLostError) return { next: 'nothing' }
    if (error instanceof SliceOverError) return handBack(error.resumeAt)
    if (error instanceof GleanSignInChangedError) return handBack()
    if (error instanceof GleanRegistrationError) {
      await stopForRegistration(held)
      return { next: 'nothing' }
    }
    if (error instanceof GleanSignInError) return fail(error.reason)
    if (error instanceof GleanAdminLostError) return fail('not_an_admin')
    if (error instanceof GleanPermissionError) return fail('missing_permission')
    if (slice) throw error
    if (isSignInLost(error)) return fail('needs_reauth')
    logger.warn('Glean could not be opened', { runId: held.runId, ...gleanFailureFields(error) })
    const wait = nextWait(progress.waits)
    if (!wait) return fail('glean_unavailable')
    await handBackRun(held, { ...progress, waits: progress.waits + 1 }, wait)
    return { next: 'continue', resumeAt: wait }
  } finally {
    await glean?.close().catch((error: unknown) => {
      logger.warn('Glean could not be closed', { runId: held.runId, ...gleanFailureFields(error) })
    })
  }
}

/**
 * Works on a run until it is done, its time is up, or it is no longer this worker's. Everything
 * done is saved as it goes, so whoever takes the run up next goes on from there. A worker that
 * fails leaves the run for the sweep to find.
 */
export async function workOnRun(
  runId: string,
  { budgetMs = RUN_SLICE_MS, signal }: { budgetMs?: number; signal?: AbortSignal } = {}
): Promise<SliceResult> {
  const claimed = await claimRun(runId)
  if (!claimed) return { next: 'nothing' }
  const { lease, progress } = claimed
  /** Not thrown on: a failed query carries what it was given, and here that is people's titles. */
  const stopped = (error: unknown) =>
    logger.error('Glean import worker stopped', { runId, ...gleanFailureFields(error) })
  try {
    const result = await runWithOutboundOrganization(lease.person.organizationId, () =>
      workOn(lease, progress, budgetMs, signal ?? new AbortController().signal)
    )
    if (result.next === 'continue') return result
  } catch (error) {
    // Paused or taken over while it was being handed back.
    if (!(error instanceof GleanRunLostError)) stopped(error)
  }
  await recordLastCounts(lease).catch(stopped)
  return { next: 'nothing' }
}
