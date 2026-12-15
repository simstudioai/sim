import { GLEAN_IMPORT_SHARED_SECTION } from '@sim/db/constants'
import { gleanImport } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { describeError } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { eq } from 'drizzle-orm'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { recordPage, restartListing } from '@/lib/glean/import/discovery'
import { ensureFolders, findPersonalWorkspace, type GleanFolder } from '@/lib/glean/import/folders'
import { gleanTrouble, importItem, putOff, readQueue } from '@/lib/glean/import/items'
import type { GleanKindImport } from '@/lib/glean/import/kinds'
import type { GleanWaitReason } from '@/lib/glean/import/ledger'
import {
  type GleanListing,
  type GleanRunProgress,
  readDiscoveryState,
} from '@/lib/glean/import/progress'
import {
  claimRun,
  failRun,
  finishRun,
  type GleanRunError,
  type GleanRunLease,
  GleanRunLostError,
  handBackRun,
  readImport,
  saveCounts,
  saveProgressInTx,
  withRun,
} from '@/lib/glean/import/runs'
import { pauseForRegistration } from '@/lib/glean/import/settings'
import { GleanRegistrationError, GleanSignInError } from '@/lib/glean/import/source'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import type { GleanCapabilities, GleanItemKind, GleanSession } from '@/lib/glean/types'
import { notifyFileListChanged } from '@/lib/realtime/notify'
import { ConnectorSourceError } from '@/connectors/source-error'

const logger = createLogger('GleanImportRun')

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** How long one worker works on a run before handing it to the next. */
const RUN_SLICE_MS = 10 * MINUTE_MS
/** How long a run stops each time Glean will not answer. After the last it goes on without. */
const GLEAN_WAITS_MS = [2, 5, 15, 30].map((minutes) => minutes * MINUTE_MS)

const BATCH_SIZE = 12
/** Items of one person's read and written at once. */
const ITEM_CONCURRENCY = 3
/** Items in a row Glean would not give before the run stops for a while. */
const MAX_WAITS_IN_A_ROW = 3
const COUNTS_EVERY_MS = 5_000
const RETRY_PASS_DELAY_MS = 1_000

/** A listing longer than this is cut short, so one that never ends cannot hold a run forever. */
const MAX_LISTING_PAGES = 2_000
/** A daily run asks for what changed since the last listing, less this much for safety. */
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

/** One worker's work on a run, with its progress as last saved. */
class Slice {
  private countedAt = 0

  constructor(
    private readonly held: GleanRunLease,
    public progress: GleanRunProgress,
    private readonly session: GleanSession,
    private readonly capabilities: GleanCapabilities,
    private readonly endsAt: number,
    private readonly signal: AbortSignal
  ) {}

  async work(): Promise<void> {
    for (const kindImport of gleanImportWiring.kinds) {
      const { kind } = kindImport
      if (this.progress.done.includes(kind)) continue
      if (this.capabilities.readable[kind].ok) {
        if (this.held.trigger !== 'retry' && this.progress.listed !== kind) await this.list(kind)
        if (this.held.trigger !== 'preview') await this.bring(kindImport)
      }
      await this.save({ done: [...this.progress.done, kind], listed: null, listing: null })
    }
  }

  private async save(change: Partial<GleanRunProgress>): Promise<void> {
    const next = { ...this.progress, ...change }
    await withRun(this.held, 'update', (tx) => saveProgressInTx(tx, this.held, next))
    this.progress = next
  }

  private checkTime(): void {
    if (this.signal.aborted || Date.now() >= this.endsAt) throw new SliceOverError()
  }

  /** Stops the run until Glean may answer again. False when it has been given its last chance. */
  private async waitForGlean(): Promise<boolean> {
    const { waits } = this.progress
    if (waits >= GLEAN_WAITS_MS.length) return false
    this.progress = { ...this.progress, waits: waits + 1 }
    throw new SliceOverError(new Date(Date.now() + GLEAN_WAITS_MS[waits]))
  }

  private async startListing(kind: GleanItemKind): Promise<GleanListing> {
    const now = new Date()
    const listing: GleanListing = {
      kind,
      startedAt: now.toISOString(),
      pages: 0,
      full: true,
      notImportable: {},
    }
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
    if (this.progress.listing?.kind !== kind) {
      this.progress = { ...this.progress, listing: await this.startListing(kind) }
    }
    while (this.progress.listing) {
      this.checkTime()
      const { listing } = this.progress
      let page: Awaited<ReturnType<GleanSession['discover']>>
      try {
        page = await this.session.discover(kind, {
          cursor: listing.cursor,
          since: listing.since ? new Date(listing.since) : undefined,
        })
      } catch (error) {
        const reason = gleanTrouble(error)
        logger.warn('Glean could not be listed', { runId: this.held.runId, kind, reason })
        const refused =
          error instanceof ConnectorSourceError && error.category === 'request_rejected'
        if (refused && listing.cursor !== undefined) {
          /** Glean forgets a cursor in time, as a run that was paused for long finds out. */
          this.progress = await restartListing(this.held, this.progress, listing)
        }
        await this.waitForGlean()
        await this.save({
          listing: null,
          listed: kind,
          unlisted: [...this.progress.unlisted, kind],
        })
        return
      }
      const stuck = page.hasMore && (!page.nextCursor || page.nextCursor === listing.cursor)
      const isLast = !page.hasMore || stuck || listing.pages + 1 >= MAX_LISTING_PAGES
      if (isLast && page.hasMore) {
        logger.warn('Glean listing was cut short', { runId: this.held.runId, kind, stuck })
      }
      this.progress = await recordPage(this.held, this.progress, listing, page, isLast)
      await this.count()
    }
  }

  /** Imports what is due of a kind, going round again for what was left unfinished. */
  private async bring(kindImport: GleanKindImport): Promise<void> {
    const { kind, landsInWorkspace } = kindImport
    const workspaceId = landsInWorkspace ? await findPersonalWorkspace(this.held.person) : null
    if (landsInWorkspace && workspaceId === null) {
      await this.putOffRest(kind, 'no_personal_workspace')
      return
    }
    let waitsInARow = 0
    for (let afterId = '', unfinished = 0; ; ) {
      this.checkTime()
      const rows = await readQueue(this.held, this.progress, kind, { afterId, limit: BATCH_SIZE })
      if (rows.length === 0) {
        if (unfinished === 0) return
        await sleep(RETRY_PASS_DELAY_MS)
        afterId = ''
        unfinished = 0
        continue
      }
      afterId = rows[rows.length - 1].id
      const folders = new Set<GleanFolder>(
        rows.map((row) => (row.section === GLEAN_IMPORT_SHARED_SECTION ? 'shared' : 'root'))
      )
      const destinations =
        workspaceId === null ? {} : await ensureFolders(this.held, workspaceId, folders)
      const attempts = await mapWithConcurrency(rows, ITEM_CONCURRENCY, (row) =>
        importItem(this.held, this.session, kindImport, row, destinations)
      )
      unfinished += attempts.filter((attempt) => attempt === 'unfinished').length
      for (const attempt of attempts) waitsInARow = attempt === 'waiting' ? waitsInARow + 1 : 0
      if (attempts.includes('settled')) {
        await this.save({ waits: 0 })
        if (workspaceId !== null) {
          await notifyFileListChanged({ entityType: 'workspace', entityId: workspaceId })
        }
      }
      await this.count()
      if (waitsInARow >= MAX_WAITS_IN_A_ROW && !(await this.waitForGlean())) {
        await this.putOffRest(kind, 'glean_unavailable')
        return
      }
    }
  }

  /** Leaves everything still due of a kind to a later run, saying why. */
  private async putOffRest(kind: GleanItemKind, reason: GleanWaitReason): Promise<void> {
    for (;;) {
      this.checkTime()
      const rows = await readQueue(this.held, this.progress, kind, { afterId: '', limit: 200 })
      if (rows.length === 0) return
      await putOff(this.held, this.progress, rows, reason)
    }
  }

  private async count(): Promise<void> {
    if (Date.now() - this.countedAt < COUNTS_EVERY_MS) return
    await saveCounts(this.held, this.progress)
    this.countedAt = Date.now()
  }
}

/**
 * Notes who the person is in Glean and what their sign-in can read. Their items are only ever
 * compared with the same person's Glean: someone else's would make every item of theirs look gone.
 */
async function recordSignIn(
  held: GleanRunLease,
  host: string,
  capabilities: GleanCapabilities
): Promise<boolean> {
  return withRun(held, 'share', async (tx) => {
    const [row] = await tx
      .select({ gleanPersonId: gleanImport.gleanPersonId, connectedAt: gleanImport.connectedAt })
      .from(gleanImport)
      .where(eq(gleanImport.id, held.importId))
      .for('update')
    const { gleanPersonId } = capabilities.person
    if (row.gleanPersonId !== null && row.gleanPersonId !== gleanPersonId) return false
    const now = new Date()
    await tx
      .update(gleanImport)
      .set({
        gleanPersonId,
        gleanHost: host,
        capabilities,
        connectedAt: row.connectedAt ?? now,
        reconnectNotifiedAt: null,
        updatedAt: now,
      })
      .where(eq(gleanImport.id, held.importId))
    return true
  })
}

async function workOn(
  held: GleanRunLease,
  progress: GleanRunProgress,
  budgetMs: number,
  signal: AbortSignal
): Promise<SliceResult> {
  let slice: Slice | undefined
  const handBack = async (resumeAt?: Date): Promise<SliceResult> => {
    await handBackRun(held, slice?.progress ?? progress, resumeAt)
    return { next: 'continue', resumeAt }
  }
  const fail = async (error: GleanRunError): Promise<SliceResult> => {
    await failRun(held, error)
    return { next: 'nothing' }
  }
  try {
    const { session, host } = await gleanImportWiring.source.open(held.person, signal)
    const capabilities = await session.probe()
    if (!(await recordSignIn(held, host, capabilities))) return await fail('different_glean_person')
    slice = new Slice(held, progress, session, capabilities, Date.now() + budgetMs, signal)
    await slice.work()
    await finishRun(held, slice.progress)
    return { next: 'nothing' }
  } catch (error) {
    if (error instanceof GleanRunLostError) return { next: 'nothing' }
    if (error instanceof SliceOverError) return handBack(error.resumeAt)
    if (error instanceof GleanRegistrationError) {
      await pauseForRegistration(held.person.organizationId)
      return { next: 'nothing' }
    }
    if (error instanceof GleanSignInError) return fail(error.reason)
    if (slice) throw error
    /** Glean could not be opened at all, so nothing has been tried yet. */
    try {
      gleanTrouble(error)
    } catch (lasting) {
      if (lasting instanceof GleanSignInError) return fail(lasting.reason)
      throw lasting
    }
    logger.warn('Glean could not be opened', { runId: held.runId, error: describeError(error) })
    if (progress.waits >= GLEAN_WAITS_MS.length) return fail('glean_unavailable')
    const resumeAt = new Date(Date.now() + GLEAN_WAITS_MS[progress.waits])
    await handBackRun(held, { ...progress, waits: progress.waits + 1 }, resumeAt)
    return { next: 'continue', resumeAt }
  }
}

/**
 * Works on a run until it is done, its time is up, or it is no longer this worker's. Everything
 * done is saved as it goes, so whoever takes the run up next goes on from there.
 */
export async function workOnRun(
  runId: string,
  { budgetMs = RUN_SLICE_MS, signal }: { budgetMs?: number; signal?: AbortSignal } = {}
): Promise<SliceResult> {
  const claimed = await claimRun(runId)
  if (!claimed) return { next: 'nothing' }
  const { lease, progress } = claimed
  try {
    return await runWithOutboundOrganization(lease.person.organizationId, () =>
      workOn(lease, progress, budgetMs, signal ?? new AbortController().signal)
    )
  } catch (error) {
    /** Paused or taken over while it was being handed back. */
    if (error instanceof GleanRunLostError) return { next: 'nothing' }
    throw error
  }
}
