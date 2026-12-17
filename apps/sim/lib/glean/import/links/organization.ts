import { db } from '@sim/db'
import { simLink, sourceImportItem, user } from '@sim/db/schema'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { GleanOrganizationProblem } from '@/lib/api/contracts/glean-import'
import { type GleanImportActor, itemLive, itemMayBeRetried } from '@/lib/glean/import/conditions'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import { revisionOf, toSimLinkFields } from '@/lib/glean/import/links/fields'
import { findCreators } from '@/lib/glean/import/links/owners'
import { type GleanItemsQuery, listItems } from '@/lib/glean/import/listing'
import {
  dealtWithBy,
  type OrganizationPerson,
  outcomeOf,
  readLastImport,
} from '@/lib/glean/import/organization'
import { readImport, readLastListing } from '@/lib/glean/import/runs'
import {
  isVariableSimLinkUrl,
  normalizeSimLinkName,
  stripSimLinkPrefix,
} from '@/lib/sim-links/validation'

/** The listed go links an admin looks through: those there are to add, and what became of them. */

const SECTION = 'go_link'

type PageQuery = Pick<GleanItemsQuery, 'cursorKeys' | 'limit'>

type ItemRow = Awaited<ReturnType<typeof listItems>>['data'][number]

const aliasOf = ({ title }: ItemRow) => stripSimLinkPrefix(title)

/** The Sim links these items became, by their IDs, with who owns each now. */
async function simLinksOf(organizationId: string, rows: ItemRow[]) {
  const ids = rows.flatMap(({ simObjectId }) => simObjectId ?? [])
  const found = await db
    .select({ link: simLink, owner: { userId: user.id, name: user.name } })
    .from(simLink)
    .leftJoin(user, eq(user.id, simLink.createdBy))
    .where(and(eq(simLink.organizationId, organizationId), inArray(simLink.id, ids)))
  return new Map(found.map(({ link, owner }) => [link.id, { ...link, owner }] as const))
}
type ImportedLink = typeof simLink.$inferSelect & { owner: OrganizationPerson | null }

/** The links that have these names in Sim, by normalized name. Only compared, never shown. */
async function linksNamed(organizationId: string, rows: ItemRow[]) {
  const names = rows.map((row) => normalizeSimLinkName(aliasOf(row)))
  const found = await db
    .select({
      id: simLink.id,
      normalizedName: simLink.normalizedName,
      url: simLink.url,
    })
    .from(simLink)
    .where(and(eq(simLink.organizationId, organizationId), inArray(simLink.normalizedName, names)))
  return new Map(found.map((link) => [link.normalizedName, link] as const))
}

/** Why confirming a link would not bring it, as Sim is now. */
function problemOf(
  row: ItemRow,
  existing: ImportedLink | undefined,
  named: Awaited<ReturnType<typeof linksNamed>>
): GleanOrganizationProblem | null {
  if (row.simObjectId && !existing) return { reason: 'deleted_in_sim', detail: null }
  if (existing && revisionOf(existing) !== row.simRevision) {
    return { reason: 'edited_in_sim', detail: null }
  }
  const url = row.sourceUrl ?? ''
  const wanted = toSimLinkFields({
    alias: aliasOf(row),
    destinationUrl: url,
    unlisted: false,
    editableByEveryone: false,
  })
  if (wanted.refusal) return { reason: 'rejected', detail: wanted.refusal.detail }
  const taken = named.get(normalizeSimLinkName(wanted.fields.name))
  if (!taken || taken.id === row.simObjectId) return null
  /** A variable link also leads somewhere without a value, which is not kept, so it may differ. */
  const isSame = !existing && taken.url === url && !isVariableSimLinkUrl(url)
  return { reason: isSame ? 'already_in_sim' : 'name_conflict', detail: null }
}

/**
 * One page of the links there are to add from the listing that can be confirmed, newest first: those
 * not in Sim yet, and those Glean has changed since. Each says who it will belong to, or belongs to,
 * and what is in its way.
 */
export async function listLinksToAdd(actor: GleanImportActor, page: PageQuery = {}) {
  const { organizationId } = actor
  const row = await readImport(actor)
  const listingRunId = row && (await readLastListing(row.id)).listingRunId
  if (!listingRunId) return { data: [], nextCursorKeys: null }
  /** In Sim at this version, or left there as someone changed it. */
  const isDone = and(
    eq(sourceImportItem.status, 'imported'),
    sql`${sourceImportItem.handledVersionKey} IS NOT DISTINCT FROM ${sourceImportItem.versionKey}`,
    sql`(${itemMayBeRetried}) IS NOT TRUE`
  )
  const { data: rows, nextCursorKeys } = await listItems(actor, {
    ...page,
    section: SECTION,
    where: and(
      itemLive,
      eq(sourceImportItem.lastSeenRunId, listingRunId),
      sql`(${isDone}) IS NOT TRUE`
    ),
  })
  const emails = rows.flatMap(({ ownerEmail }) => ownerEmail ?? [])
  const [creators, own, named] = await Promise.all([
    findCreators(db, organizationId, emails),
    simLinksOf(organizationId, rows),
    linksNamed(organizationId, rows),
  ])
  const data = rows.map((row) => {
    const existing = row.simObjectId ? own.get(row.simObjectId) : undefined
    const creator = row.ownerEmail ? creators.get(row.ownerEmail) : undefined
    return {
      id: row.id,
      name: row.title,
      url: row.sourceUrl ?? '',
      selected: row.selected,
      isInSim: existing !== undefined,
      owner: (existing ? existing.owner : creator) ?? null,
      problem: problemOf(row, existing, named),
    }
  })
  return { data, nextCursorKeys }
}

/**
 * One page of what became of the links the latest import was for. One that was brought is
 * shown as it is in Sim, since Glean may have listed something else under it since, and any other as
 * it is in Glean, such as under the new name that was taken.
 */
export async function listLinkResults(actor: GleanImportActor, page: PageQuery = {}) {
  const row = await readImport(actor)
  const last = row && (await readLastImport(row.id))
  if (!last) return { data: [], nextCursorKeys: null }
  const { data: rows, nextCursorKeys } = await listItems(actor, {
    ...page,
    section: SECTION,
    where: dealtWithBy(last.run),
  })
  const own = await simLinksOf(actor.organizationId, rows)
  const data = rows.map((item) => {
    const link = item.simObjectId ? own.get(item.simObjectId) : undefined
    const outcome = outcomeOf(last.run, item)
    const shown = outcome === 'imported' ? link : undefined
    return {
      id: item.id,
      name: shown ? `go/${shown.name}` : item.title,
      url: outcome === 'gone' ? null : (shown?.url ?? item.sourceUrl),
      outcome,
      detail: item.detail,
      notes: outcome === 'imported' ? (item.notes as GleanImportNote[]) : [],
      owner: link?.owner ?? null,
    }
  })
  return { data, nextCursorKeys }
}
