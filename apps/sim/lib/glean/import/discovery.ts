import { sourceImport, sourceImportItem } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { sanitizeForJsonb, truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, count, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { DbTransaction } from '@/lib/db/types'
import {
  type GleanImportSection,
  gleanImportSectionOf,
  isSharedSection,
} from '@/lib/glean/import/ledger'
import { type MeetingIdentity, matchMeeting, refPartIds } from '@/lib/glean/import/meeting-parts'
import {
  type GleanDiscoveryState,
  type GleanListing,
  type GleanRunProgress,
  newListing,
  readDiscoveryState,
} from '@/lib/glean/import/progress'
import {
  type GleanRunLease,
  goneValues,
  saveProgressInTx,
  UNLISTED_VALUES,
  withRun,
} from '@/lib/glean/import/runs'
import { isNewlyOwn, readModes, startsTicked } from '@/lib/glean/import/ticking'
import type {
  GleanDiscoverResult,
  GleanItemKind,
  GleanItemRef,
  GleanMeetingRef,
} from '@/lib/glean/types'

/**
 * "Shared with you" can hold every document a person may open, or every agent they may use, so only
 * this many of each are kept to choose from. The rest are counted.
 */
const MAX_SHARED_ITEMS = 5_000

/** Pages in a row of nothing new after which a listing is taken to be going round. */
const MAX_STALE_PAGES = 50
/** What is passed over is not kept, so only how much of it there was can tell that it repeats. */
const MAX_PASSED_OVER = 1_000_000

const TITLE_MAX_LENGTH = 1_000
const URL_MAX_LENGTH = 4_000
const NOTE_MAX_LENGTH = 480
/** As long as an address can be. A longer one is left out, since cut short it would be another. */
const EMAIL_MAX_LENGTH = 320
const MAX_PREVIEW_NOTES = 20

/**
 * Kinds whose listing can be a few minutes behind, so that a change seems undone. What was listed
 * with a later date stands.
 */
const MAY_LAG: ReadonlySet<GleanItemKind> = new Set(['memory'])

type ModeOf = Awaited<ReturnType<typeof readModes>>
type ItemInsert = typeof sourceImportItem.$inferInsert

/** Titles and notes are Glean's, so they are cut to what the record and its readers can hold. */
function listedText(value: string, maxLength: number): string {
  return truncateAtCodePoint(sanitizeForJsonb(value), maxLength)
}

/** Whose an item is, for the organization's import, where it may be anyone's. */
function ownerEmailOf(ref: GleanItemRef, { person }: GleanRunLease): string | null {
  const email =
    person.scope === 'organization' && ref.ownerEmail
      ? sanitizeForJsonb(ref.ownerEmail).trim()
      : undefined
  return email && email.length <= EMAIL_MAX_LENGTH ? email : null
}

/** What a listing says of an item, whether it is new or known. */
function listedValues(ref: GleanItemRef, held: GleanRunLease, now: Date) {
  return {
    kind: ref.kind,
    section: gleanImportSectionOf(ref.kind, ref.ownedByCaller),
    ownedByCaller: ref.ownedByCaller,
    ownerEmail: ownerEmailOf(ref, held),
    title: listedText(ref.title, TITLE_MAX_LENGTH) || 'Untitled',
    sourceUrl:
      ref.sourceUrl && ref.sourceUrl.length <= URL_MAX_LENGTH
        ? sanitizeForJsonb(ref.sourceUrl)
        : null,
    previewNotes: (ref.previewNotes ?? [])
      .slice(0, MAX_PREVIEW_NOTES)
      .map((note) => listedText(note, NOTE_MAX_LENGTH)),
    sourceUpdatedAt: ref.updatedAt ?? null,
    goneAt: null,
    lastSeenRunId: held.runId,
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
      id: sourceImportItem.id,
      externalId: sourceImportItem.externalId,
      summaryExternalId: sourceImportItem.summaryExternalId,
      notesExternalId: sourceImportItem.notesExternalId,
      versionKey: sourceImportItem.versionKey,
      lastSeenRunId: sourceImportItem.lastSeenRunId,
    })
    .from(sourceImportItem)
    .where(
      and(
        eq(sourceImportItem.importId, held.importId),
        eq(sourceImportItem.kind, 'meeting'),
        or(
          inArray(sourceImportItem.externalId, ids),
          inArray(sourceImportItem.summaryExternalId, ids),
          inArray(sourceImportItem.notesExternalId, ids)
        )
      )
    )
    .orderBy(asc(sourceImportItem.id))
    .for('update')
  let fresh = false
  for (const ref of refs) {
    const values = listedValues(ref, held, now)
    const { changed, added } = matchMeeting(ref, known)
    if (added || changed.some((row) => row.lastSeenRunId !== held.runId)) fresh = true
    for (const row of changed) {
      known[known.findIndex(({ id }) => id === row.id)] = row
      await tx
        .update(sourceImportItem)
        .set({
          ...values,
          summaryExternalId: row.summaryExternalId,
          notesExternalId: row.notesExternalId,
          versionKey: row.versionKey,
          ...(ref.updatedAt && { sortAt: ref.updatedAt }),
        })
        .where(eq(sourceImportItem.id, row.id))
    }
    if (added) {
      const id = generateId()
      known.push({ ...added, id, lastSeenRunId: held.runId })
      await tx.insert(sourceImportItem).values({
        ...values,
        ...added,
        id,
        importId: held.importId,
        selected: startsTicked(ref, modeOf, held.person.scope),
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
  const inImport = eq(sourceImportItem.importId, held.importId)
  const rows = await tx
    .select({
      externalId: sourceImportItem.externalId,
      lastSeenRunId: sourceImportItem.lastSeenRunId,
    })
    .from(sourceImportItem)
    .where(
      and(
        inImport,
        eq(sourceImportItem.kind, kind),
        inArray(
          sourceImportItem.externalId,
          listed.map((ref) => ref.externalId)
        )
      )
    )
  const known = new Map(rows.map((row) => [row.externalId, row.lastSeenRunId]))
  const sharedSection = gleanImportSectionOf(kind, false)
  const isShared = (ref: GleanItemRef) => !ref.ownedByCaller && isSharedSection(sharedSection)
  let kept = listed
  if (listed.some((ref) => isShared(ref) && !known.has(ref.externalId))) {
    const [stored] = await tx
      .select({ shared: count() })
      .from(sourceImportItem)
      .where(
        and(inImport, eq(sourceImportItem.section, sharedSection), isNull(sourceImportItem.goneAt))
      )
    let room = MAX_SHARED_ITEMS - stored.shared
    /** One that comes back is let in whatever the room: the person may have imported it. */
    kept = listed.filter((ref) => !isShared(ref) || known.has(ref.externalId) || room-- > 0)
  }
  const values = kept.map(
    (ref): ItemInsert => ({
      ...listedValues(ref, held, now),
      id: generateId(),
      importId: held.importId,
      externalId: ref.externalId,
      versionKey: ref.versionKey,
      selected: startsTicked(ref, modeOf, held.person.scope),
      sortAt: ref.updatedAt ?? now,
      createdAt: now,
    })
  )
  const isOlder = MAY_LAG.has(kind)
    ? /** One without a date may be older, so it never replaces one that has a date. */
      sql`(${sourceImportItem.sourceUpdatedAt} IS NOT NULL AND (excluded.source_updated_at IS NULL
        OR excluded.source_updated_at < ${sourceImportItem.sourceUpdatedAt}))`
    : sql`false`
  const newest = (column: AnyPgColumn) =>
    sql`CASE WHEN ${isOlder} THEN ${column} ELSE excluded.${sql.identifier(column.name)} END`
  if (values.length > 0) {
    await tx
      .insert(sourceImportItem)
      .values(values)
      .onConflictDoUpdate({
        target: [sourceImportItem.importId, sourceImportItem.kind, sourceImportItem.externalId],
        set: {
          section: sql`excluded.section`,
          selected: sql`${sourceImportItem.selected} OR (excluded.selected AND ${isNewlyOwn})`,
          ownedByCaller: sql`excluded.owned_by_caller`,
          ownerEmail: sql`excluded.owner_email`,
          title: newest(sourceImportItem.title),
          /** An agent's link is put together from where the person's documents are, which may go. */
          sourceUrl:
            kind === 'agent'
              ? sql`coalesce(excluded.source_url, ${sourceImportItem.sourceUrl})`
              : sql`excluded.source_url`,
          previewNotes: newest(sourceImportItem.previewNotes),
          sourceUpdatedAt: newest(sourceImportItem.sourceUpdatedAt),
          sortAt: sql`coalesce(${newest(sourceImportItem.sourceUpdatedAt)}, ${sourceImportItem.sortAt})`,
          versionKey: newest(sourceImportItem.versionKey),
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
 * nothing out, what was not listed is marked as gone from Glean. Not so in a section Glean named
 * nothing of where there were items before: an empty answer is more often Glean's trouble than
 * everything deleted, so it is not believed, and all of it is listed again next time.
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
      .select({ discoveryState: sourceImport.discoveryState })
      .from(sourceImport)
      .where(eq(sourceImport.id, held.importId))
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
      sections: [
        ...new Set([
          ...listing.sections,
          ...refs.map((ref) => gleanImportSectionOf(kind, ref.ownedByCaller)),
        ]),
      ],
      unopened: listing.unopened + (page.unopened ?? 0),
      ownersUnknown: listing.ownersUnknown || (page.ownersUnknown ?? false),
      notImportable: addCount(
        addCount(listing.notImportable, kind, page.notImportable ?? 0),
        gleanImportSectionOf(kind, false),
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
    if (complete) {
      let doubted = false
      const missing = and(
        eq(sourceImportItem.importId, held.importId),
        eq(sourceImportItem.kind, kind),
        isNull(sourceImportItem.goneAt),
        sql`${sourceImportItem.lastSeenRunId} IS DISTINCT FROM ${held.runId}`
      )
      if (listed.full) {
        await tx
          .update(sourceImportItem)
          .set(goneValues(held, now))
          .where(and(missing, inArray(sourceImportItem.section, listed.sections)))
        const [unexplained] = await tx
          .select({ id: sourceImportItem.id })
          .from(sourceImportItem)
          .where(missing)
          .limit(1)
        doubted = unexplained !== undefined
      }
      if (held.person.scope === 'organization') {
        /** What is left is not believed to be gone, but to be hidden is reason enough. */
        const known = or(
          isNotNull(sourceImportItem.ownerEmail),
          isNotNull(sourceImportItem.sourceUrl)
        )
        await tx.update(sourceImportItem).set(UNLISTED_VALUES).where(and(missing, known))
      }
      const trusted = listed.full && !doubted
      const state = readDiscoveryState(row.discoveryState)
      const before = state[kind]
      const after: GleanDiscoveryState = {
        ...state,
        [kind]: {
          listedAt: listed.startedAt,
          unopened: listed.unopened,
          ownersUnknown: listed.ownersUnknown,
          fullyListedAt: trusted ? listed.startedAt : doubted ? undefined : before?.fullyListedAt,
          notImportable: trusted ? listed.notImportable : (before?.notImportable ?? {}),
        },
      }
      await tx
        .update(sourceImport)
        .set({ discoveryState: after, updatedAt: now })
        .where(eq(sourceImport.id, held.importId))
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
      .update(sourceImportItem)
      .set({ lastSeenRunId: null })
      .where(
        and(
          eq(sourceImportItem.importId, held.importId),
          eq(sourceImportItem.kind, listing.kind),
          eq(sourceImportItem.lastSeenRunId, held.runId)
        )
      )
    const next: GleanRunProgress = {
      ...progress,
      listing: {
        ...newListing(listing.kind, new Date()),
        since: listing.since,
        restarts: listing.restarts + 1,
      },
    }
    await saveProgressInTx(tx, held, next)
    return next
  })
}
