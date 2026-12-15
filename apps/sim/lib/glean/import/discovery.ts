import { GLEAN_IMPORT_SHARED_SECTION } from '@sim/db/constants'
import { gleanImport, gleanImportItem } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { sanitizeForJsonb, truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { type GleanImportSection, gleanImportSectionOf } from '@/lib/glean/import/ledger'
import { type MeetingIdentity, matchMeeting, refPartIds } from '@/lib/glean/import/meeting-parts'
import {
  type GleanDiscoveryState,
  type GleanListing,
  type GleanRunProgress,
  readDiscoveryState,
} from '@/lib/glean/import/progress'
import { type GleanRunLease, saveProgressInTx, withRun } from '@/lib/glean/import/runs'
import { readModes, startsTicked } from '@/lib/glean/import/ticking'
import type {
  GleanDiscoverResult,
  GleanItemKind,
  GleanItemRef,
  GleanMeetingRef,
} from '@/lib/glean/types'

/**
 * "Shared with you" can hold every document a person may open, so only this many are kept to
 * choose from. The rest are counted.
 */
const MAX_SHARED_ITEMS = 5_000

/** Pages in a row of nothing new after which a listing is taken to be going round. */
const MAX_STALE_PAGES = 50
/** What is passed over is not kept, so only how much of it there was can tell that it repeats. */
const MAX_PASSED_OVER = 1_000_000

const TITLE_MAX_LENGTH = 1_000
const URL_MAX_LENGTH = 4_000
const NOTE_MAX_LENGTH = 480
const MAX_PREVIEW_NOTES = 20

type ModeOf = Awaited<ReturnType<typeof readModes>>
type ItemInsert = typeof gleanImportItem.$inferInsert

/** Titles and notes are Glean's, so they are cut to what the record and its readers can hold. */
function listedText(value: string, maxLength: number): string {
  return truncateAtCodePoint(sanitizeForJsonb(value), maxLength)
}

/** What a listing says of an item, whether it is new or known. */
function listedValues(ref: GleanItemRef, runId: string, now: Date) {
  return {
    kind: ref.kind,
    section: gleanImportSectionOf(ref.kind, ref.ownedByCaller),
    ownedByCaller: ref.ownedByCaller,
    title: listedText(ref.title, TITLE_MAX_LENGTH) || 'Untitled',
    sourceUrl: ref.sourceUrl && ref.sourceUrl.length <= URL_MAX_LENGTH ? ref.sourceUrl : null,
    previewNotes: (ref.previewNotes ?? [])
      .slice(0, MAX_PREVIEW_NOTES)
      .map((note) => listedText(note, NOTE_MAX_LENGTH)),
    gleanUpdatedAt: ref.updatedAt ?? null,
    goneAt: null,
    lastSeenRunId: runId,
    updatedAt: now,
  }
}

/** What a page came to. */
interface PageOutcome {
  /** Whether it had anything this run had not seen. */
  fresh: boolean
  /** Items there was no room for. */
  leftOut: number
}

async function recordMeetings(
  tx: DbTransaction,
  held: GleanRunLease,
  refs: GleanMeetingRef[],
  modeOf: ModeOf,
  now: Date
): Promise<PageOutcome> {
  const ids = refs.flatMap(refPartIds)
  if (ids.length === 0) return { fresh: false, leftOut: 0 }
  const known: (MeetingIdentity & { id: string; lastSeenRunId: string | null })[] = await tx
    .select({
      id: gleanImportItem.id,
      externalId: gleanImportItem.externalId,
      summaryExternalId: gleanImportItem.summaryExternalId,
      notesExternalId: gleanImportItem.notesExternalId,
      versionKey: gleanImportItem.versionKey,
      lastSeenRunId: gleanImportItem.lastSeenRunId,
    })
    .from(gleanImportItem)
    .where(
      and(
        eq(gleanImportItem.importId, held.importId),
        eq(gleanImportItem.kind, 'meeting'),
        or(
          inArray(gleanImportItem.externalId, ids),
          inArray(gleanImportItem.summaryExternalId, ids),
          inArray(gleanImportItem.notesExternalId, ids)
        )
      )
    )
    .orderBy(asc(gleanImportItem.id))
    .for('update')
  let fresh = false
  for (const ref of refs) {
    const values = listedValues(ref, held.runId, now)
    const { changed, added } = matchMeeting(ref, known)
    if (added || changed.some((row) => row.lastSeenRunId !== held.runId)) fresh = true
    for (const row of changed) {
      known[known.findIndex(({ id }) => id === row.id)] = row
      await tx
        .update(gleanImportItem)
        .set({
          ...values,
          summaryExternalId: row.summaryExternalId,
          notesExternalId: row.notesExternalId,
          versionKey: row.versionKey,
          ...(ref.updatedAt && { sortAt: ref.updatedAt }),
        })
        .where(eq(gleanImportItem.id, row.id))
    }
    if (added) {
      const id = generateId()
      known.push({ ...added, id, lastSeenRunId: held.runId })
      await tx.insert(gleanImportItem).values({
        ...values,
        ...added,
        id,
        importId: held.importId,
        selected: startsTicked(ref, modeOf),
        sortAt: ref.updatedAt ?? now,
        createdAt: now,
      })
    }
  }
  return { fresh, leftOut: 0 }
}

/** Records a page of anything but meetings. */
async function recordItems(
  tx: DbTransaction,
  held: GleanRunLease,
  kind: GleanItemKind,
  refs: GleanItemRef[],
  modeOf: ModeOf,
  now: Date
): Promise<PageOutcome> {
  const listed = [...new Map(refs.map((ref) => [ref.externalId, ref])).values()]
  if (listed.length === 0) return { fresh: false, leftOut: 0 }
  const inImport = eq(gleanImportItem.importId, held.importId)
  const rows = await tx
    .select({
      externalId: gleanImportItem.externalId,
      lastSeenRunId: gleanImportItem.lastSeenRunId,
    })
    .from(gleanImportItem)
    .where(
      and(
        inImport,
        eq(gleanImportItem.kind, kind),
        inArray(
          gleanImportItem.externalId,
          listed.map((ref) => ref.externalId)
        )
      )
    )
  const known = new Map(rows.map((row) => [row.externalId, row.lastSeenRunId]))
  const isShared = (ref: GleanItemRef) =>
    gleanImportSectionOf(kind, ref.ownedByCaller) === GLEAN_IMPORT_SHARED_SECTION
  let kept = listed
  if (listed.some((ref) => isShared(ref) && !known.has(ref.externalId))) {
    const [stored] = await tx
      .select({ shared: count() })
      .from(gleanImportItem)
      .where(
        and(
          inImport,
          eq(gleanImportItem.section, GLEAN_IMPORT_SHARED_SECTION),
          isNull(gleanImportItem.goneAt)
        )
      )
    let room = MAX_SHARED_ITEMS - stored.shared
    /** One that comes back is let in whatever the room: the person may have imported it. */
    kept = listed.filter((ref) => !isShared(ref) || known.has(ref.externalId) || room-- > 0)
  }
  const values = kept.map(
    (ref): ItemInsert => ({
      ...listedValues(ref, held.runId, now),
      id: generateId(),
      importId: held.importId,
      externalId: ref.externalId,
      versionKey: ref.versionKey,
      selected: startsTicked(ref, modeOf),
      sortAt: ref.updatedAt ?? now,
      createdAt: now,
    })
  )
  if (values.length > 0) {
    await tx
      .insert(gleanImportItem)
      .values(values)
      .onConflictDoUpdate({
        target: [gleanImportItem.importId, gleanImportItem.kind, gleanImportItem.externalId],
        set: {
          section: sql`excluded.section`,
          ownedByCaller: sql`excluded.owned_by_caller`,
          title: sql`excluded.title`,
          sourceUrl: sql`excluded.source_url`,
          previewNotes: sql`excluded.preview_notes`,
          gleanUpdatedAt: sql`excluded.glean_updated_at`,
          sortAt: sql`coalesce(excluded.glean_updated_at, ${gleanImportItem.sortAt})`,
          versionKey: sql`excluded.version_key`,
          lastSeenRunId: sql`excluded.last_seen_run_id`,
          goneAt: null,
          updatedAt: now,
        },
      })
  }
  return {
    fresh: kept.some((ref) => known.get(ref.externalId) !== held.runId),
    leftOut: listed.length - kept.length,
  }
}

function addCount(
  counts: GleanListing['notImportable'],
  section: GleanImportSection,
  more: number
) {
  return more === 0 ? counts : { ...counts, [section]: (counts[section] ?? 0) + more }
}

/**
 * Records one listed page and the place to go on from, together, so a worker that stops in between
 * lists that page again and changes nothing by it. After the last page of a listing that left
 * nothing out, what was not listed is marked as gone from Glean.
 */
export async function recordPage(
  held: GleanRunLease,
  progress: GleanRunProgress,
  listing: GleanListing,
  page: GleanDiscoverResult
): Promise<GleanRunProgress> {
  const { kind } = listing
  return withRun(held, 'update', async (tx) => {
    const now = new Date()
    /** Also what keeps a person's change of mind from crossing with the items it is about. */
    const [row] = await tx
      .select({ discoveryState: gleanImport.discoveryState })
      .from(gleanImport)
      .where(eq(gleanImport.id, held.importId))
      .for('update')
    const modeOf = await readModes(tx, held.importId)
    const refs = page.refs.filter((ref) => ref.kind === kind)
    const { fresh, leftOut } =
      kind === 'meeting'
        ? await recordMeetings(
            tx,
            held,
            refs.filter((ref): ref is GleanMeetingRef => ref.kind === 'meeting'),
            modeOf,
            now
          )
        : await recordItems(tx, held, kind, refs, modeOf, now)
    const passedOver = leftOut + (page.notImportable ?? 0)
    const passedOverBefore = Object.values(listing.notImportable).reduce((a, b) => a + b, 0)
    const advanced = fresh || (passedOver > 0 && passedOverBefore + passedOver < MAX_PASSED_OVER)
    const stalePages = advanced ? 0 : listing.stalePages + 1
    /** It leads nowhere, or round in a circle: there is no end of it to reach. */
    const broken =
      page.hasMore &&
      (!page.nextCursor || page.nextCursor === listing.cursor || stalePages >= MAX_STALE_PAGES)
    const listed: GleanListing = {
      ...listing,
      cursor: page.nextCursor,
      stalePages,
      full: listing.full && page.coverage === 'full',
      notImportable: addCount(
        addCount(listing.notImportable, kind, page.notImportable ?? 0),
        GLEAN_IMPORT_SHARED_SECTION,
        leftOut
      ),
    }
    if (page.hasMore && !broken) {
      const next = { ...progress, listing: listed, waits: 0 }
      await saveProgressInTx(tx, held, next)
      return next
    }
    /** Cut short: what the listing did not reach is neither gone nor found, and the run says so. */
    const complete = !page.hasMore
    if (complete && listed.full) {
      await tx
        .update(gleanImportItem)
        .set({ goneAt: now, updatedAt: now })
        .where(
          and(
            eq(gleanImportItem.importId, held.importId),
            eq(gleanImportItem.kind, kind),
            isNull(gleanImportItem.goneAt),
            sql`${gleanImportItem.lastSeenRunId} IS DISTINCT FROM ${held.runId}`
          )
        )
    }
    if (complete) {
      const state = readDiscoveryState(row.discoveryState)
      const before = state[kind]
      const after: GleanDiscoveryState = {
        ...state,
        [kind]: {
          listedAt: listed.startedAt,
          fullyListedAt: listed.full ? listed.startedAt : before?.fullyListedAt,
          notImportable: listed.full ? listed.notImportable : (before?.notImportable ?? {}),
        },
      }
      await tx
        .update(gleanImport)
        .set({ discoveryState: after, updatedAt: now })
        .where(eq(gleanImport.id, held.importId))
    }
    const next: GleanRunProgress = {
      ...progress,
      listing: null,
      listed: kind,
      unlisted: complete ? progress.unlisted : [...progress.unlisted, kind],
      waits: 0,
      notImportable: { ...progress.notImportable, ...listed.notImportable },
    }
    await saveProgressInTx(tx, held, next)
    return next
  })
}

/** Starts a kind's listing over, forgetting what this run had seen of it. */
export async function restartListing(
  held: GleanRunLease,
  progress: GleanRunProgress,
  listing: GleanListing
): Promise<GleanRunProgress> {
  return withRun(held, 'update', async (tx) => {
    await tx
      .update(gleanImportItem)
      .set({ lastSeenRunId: null })
      .where(
        and(
          eq(gleanImportItem.importId, held.importId),
          eq(gleanImportItem.kind, listing.kind),
          eq(gleanImportItem.lastSeenRunId, held.runId)
        )
      )
    const next: GleanRunProgress = {
      ...progress,
      listing: {
        ...listing,
        startedAt: new Date().toISOString(),
        cursor: undefined,
        stalePages: 0,
        restarts: listing.restarts + 1,
        full: true,
        notImportable: {},
      },
    }
    await saveProgressInTx(tx, held, next)
    return next
  })
}
