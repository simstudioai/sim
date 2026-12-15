import { GLEAN_IMPORT_SHARED_SECTION } from '@sim/db/constants'
import { gleanImport, gleanImportChoice, gleanImportItem } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { sanitizeForJsonb, truncate } from '@sim/utils/string'
import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import {
  defaultGleanImportMode,
  type GleanImportSection,
  gleanImportSectionOf,
} from '@/lib/glean/import/ledger'
import { type MeetingIdentity, matchMeeting, refPartIds } from '@/lib/glean/import/meeting-parts'
import {
  type GleanDiscoveryState,
  type GleanListing,
  type GleanRunProgress,
  readDiscoveryState,
} from '@/lib/glean/import/progress'
import { type GleanRunLease, saveProgressInTx, withRun } from '@/lib/glean/import/runs'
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

const TITLE_MAX_LENGTH = 1_000
const URL_MAX_LENGTH = 4_000
const NOTE_MAX_LENGTH = 480
const MAX_PREVIEW_NOTES = 20

type ItemInsert = typeof gleanImportItem.$inferInsert

/** Titles and notes are Glean's, so they are cut to what the record and its readers can hold. */
function listedText(value: string, maxLength: number): string {
  return truncate(sanitizeForJsonb(value), maxLength)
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

/** Whether a section's new items start ticked. */
async function readModes(
  tx: DbTransaction,
  importId: string
): Promise<(section: GleanImportSection) => boolean> {
  const rows = await tx
    .select({ section: gleanImportChoice.section, mode: gleanImportChoice.mode })
    .from(gleanImportChoice)
    .where(eq(gleanImportChoice.importId, importId))
  const chosen = new Map(rows.map((row) => [row.section, row.mode]))
  return (section) =>
    (chosen.get(section) ?? defaultGleanImportMode(section)) === 'all_except_excluded'
}

/** Something another person owns is only ever a person's own explicit choice. */
function startsSelected(
  ref: GleanItemRef,
  sectionIsTicked: (section: GleanImportSection) => boolean
): boolean {
  const section = gleanImportSectionOf(ref.kind, ref.ownedByCaller)
  if (!ref.ownedByCaller && section !== GLEAN_IMPORT_SHARED_SECTION) return false
  return sectionIsTicked(section)
}

async function recordMeetings(
  tx: DbTransaction,
  held: GleanRunLease,
  refs: GleanMeetingRef[],
  sectionIsTicked: (section: GleanImportSection) => boolean,
  now: Date
): Promise<void> {
  const ids = refs.flatMap(refPartIds)
  if (ids.length === 0) return
  const known: (MeetingIdentity & { id: string })[] = await tx
    .select({
      id: gleanImportItem.id,
      externalId: gleanImportItem.externalId,
      summaryExternalId: gleanImportItem.summaryExternalId,
      notesExternalId: gleanImportItem.notesExternalId,
      versionKey: gleanImportItem.versionKey,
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
  for (const ref of refs) {
    const values = listedValues(ref, held.runId, now)
    const { changed, added } = matchMeeting(ref, known)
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
      known.push({ ...added, id })
      await tx.insert(gleanImportItem).values({
        ...values,
        ...added,
        id,
        importId: held.importId,
        selected: startsSelected(ref, sectionIsTicked),
        sortAt: ref.updatedAt ?? now,
        createdAt: now,
      })
    }
  }
}

/** Records a page of anything but meetings, returning how many were left out for want of room. */
async function recordItems(
  tx: DbTransaction,
  held: GleanRunLease,
  kind: GleanItemKind,
  refs: GleanItemRef[],
  sectionIsTicked: (section: GleanImportSection) => boolean,
  now: Date
): Promise<number> {
  const listed = [...new Map(refs.map((ref) => [ref.externalId, ref])).values()]
  if (listed.length === 0) return 0
  const inImport = eq(gleanImportItem.importId, held.importId)
  let kept = listed
  if (
    listed.some(
      (ref) => gleanImportSectionOf(kind, ref.ownedByCaller) === GLEAN_IMPORT_SHARED_SECTION
    )
  ) {
    const [stored] = await tx
      .select({ shared: count() })
      .from(gleanImportItem)
      .where(and(inImport, eq(gleanImportItem.section, GLEAN_IMPORT_SHARED_SECTION)))
    const ids = listed.map((ref) => ref.externalId)
    const rows = await tx
      .select({ externalId: gleanImportItem.externalId })
      .from(gleanImportItem)
      .where(
        and(inImport, eq(gleanImportItem.kind, kind), inArray(gleanImportItem.externalId, ids))
      )
    const known = new Set(rows.map((row) => row.externalId))
    let room = MAX_SHARED_ITEMS - stored.shared
    kept = listed.filter((ref) => ref.ownedByCaller || known.has(ref.externalId) || room-- > 0)
  }
  const values = kept.map(
    (ref): ItemInsert => ({
      ...listedValues(ref, held.runId, now),
      id: generateId(),
      importId: held.importId,
      externalId: ref.externalId,
      versionKey: ref.versionKey,
      selected: startsSelected(ref, sectionIsTicked),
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
  return listed.length - kept.length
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
  page: GleanDiscoverResult,
  isLast: boolean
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
    const sectionIsTicked = await readModes(tx, held.importId)
    const refs = page.refs.filter((ref) => ref.kind === kind)
    let leftOut = 0
    if (kind === 'meeting') {
      const meetings = refs.filter((ref): ref is GleanMeetingRef => ref.kind === 'meeting')
      await recordMeetings(tx, held, meetings, sectionIsTicked, now)
    } else {
      leftOut = await recordItems(tx, held, kind, refs, sectionIsTicked, now)
    }
    const listed: GleanListing = {
      ...listing,
      cursor: page.nextCursor,
      pages: listing.pages + 1,
      full: listing.full && page.coverage === 'full',
      notImportable: addCount(
        addCount(listing.notImportable, kind, page.notImportable ?? 0),
        GLEAN_IMPORT_SHARED_SECTION,
        leftOut
      ),
    }
    if (!isLast) {
      const next = { ...progress, listing: listed, waits: 0 }
      await saveProgressInTx(tx, held, next)
      return next
    }
    /** Cut short by Glean or by a cursor that went nowhere: what it did not reach is not gone. */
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
        pages: 0,
        full: true,
        notImportable: {},
      },
    }
    await saveProgressInTx(tx, held, next)
    return next
  })
}
