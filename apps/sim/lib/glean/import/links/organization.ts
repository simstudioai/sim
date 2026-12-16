import { db } from '@sim/db'
import { simLink, sourceImportItem, sourceImportRun, user } from '@sim/db/schema'
import { and, desc, eq, inArray, lte, ne, not, or, type SQL, sql } from 'drizzle-orm'
import type { CursorKey } from '@/lib/api/list-query'
import {
  type GleanImportActor,
  itemLive,
  itemMayBeRetried,
  runUnfinished,
} from '@/lib/glean/import/conditions'
import { leadsToTheSame, revisionOf, toSimLinkFields } from '@/lib/glean/import/links/fields'
import { findCreators, type LinkOwner } from '@/lib/glean/import/links/owners'
import { listItems } from '@/lib/glean/import/listing'
import {
  type GleanImportRow,
  type GleanImportRunRow,
  readDiscoveryState,
} from '@/lib/glean/import/progress'
import { readImport } from '@/lib/glean/import/runs'
import { readSettings } from '@/lib/glean/import/settings'
import type { GleanConnection } from '@/lib/glean/import/source'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import { readListedLinkFacts } from '@/lib/glean/listed-link'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'
import { isVariableSimLinkUrl, normalizeSimLinkName } from '@/lib/sim-links/validation'

/**
 * What an organization's admins see of its import of listed go links: where it stands, the links
 * there are to add, and what became of those the last import was for.
 */

const SECTION = 'go_link'

/** Why this admin can start nothing now. */
export type OrganizationLinksBlock =
  | 'imports_off'
  | 'links_off'
  | Exclude<GleanConnection, 'connected'>

async function blockOf(actor: GleanImportActor): Promise<OrganizationLinksBlock | null> {
  const [settings, linksOn, connection] = await Promise.all([
    readSettings(actor.organizationId),
    isSimLinksEnabled(actor.organizationId),
    gleanImportWiring.source.connection(actor),
  ])
  if (!settings?.enabled) return 'imports_off'
  if (!linksOn) return 'links_off'
  return connection === 'connected' ? null : connection
}

export async function readStarter({ startedBy }: GleanImportRunRow): Promise<LinkOwner | null> {
  if (startedBy === null) return null
  const [row] = await db
    .select({ userId: user.id, name: user.name })
    .from(user)
    .where(eq(user.id, startedBy))
  return row ?? null
}

/** The latest run there is of a sort, with who started it. */
async function latestRun(importId: string, where?: SQL) {
  const [row] = await db
    .select({ run: sourceImportRun, startedBy: { userId: user.id, name: user.name } })
    .from(sourceImportRun)
    .leftJoin(user, eq(user.id, sourceImportRun.startedBy))
    .where(and(eq(sourceImportRun.importId, importId), where))
    .orderBy(desc(sourceImportRun.createdAt), desc(sourceImportRun.id))
    .limit(1)
  return row ?? null
}

const lastImport = (importId: string) =>
  latestRun(importId, and(ne(sourceImportRun.trigger, 'preview'), not(runUnfinished)))

/**
 * What became of each link an import was for. A link it did not get to has no outcome, and one it
 * found as it had left it was not among those it was for.
 */
export type OrganizationLinkOutcome =
  | 'brought'
  | 'already_in_sim'
  | 'name_conflict'
  | 'edited_in_sim'
  | 'deleted_in_sim'
  | 'gone'
  | 'rejected'
  | 'failed'
  | 'waiting'

/** The items an import settled, or could not because Glean had stopped listing them by then. */
function dealtWithBy(run: GleanImportRunRow): SQL | undefined {
  const confirmed = sql`${sourceImportItem.id} IN (SELECT jsonb_array_elements_text(${sourceImportRun.progress} -> 'confirmedIds') FROM ${sourceImportRun} WHERE ${sourceImportRun.id} = ${run.id})`
  return or(eq(sourceImportItem.settledRunId, run.id), and(confirmed, goneDuring(run)))
}

const goneDuring = (run: GleanImportRunRow) =>
  run.completedAt === null ? sql`false` : lte(sourceImportItem.goneAt, run.completedAt)

const outcomeOf = (run: GleanImportRunRow) => sql<OrganizationLinkOutcome>`CASE
  WHEN ${goneDuring(run)} THEN 'gone'
  WHEN ${sourceImportItem.status} = 'deleted_in_sim' THEN 'deleted_in_sim'
  WHEN ${sourceImportItem.reason} IS NULL THEN 'brought'
  WHEN ${inArray(sourceImportItem.reason, ['already_in_sim', 'name_conflict', 'edited_in_sim', 'rejected'])} THEN ${sourceImportItem.reason}
  WHEN ${inArray(sourceImportItem.reason, ['rate_limited', 'glean_unavailable'])} THEN 'waiting'
  ELSE 'failed'
END`

async function countOutcomes(importId: string, run: GleanImportRunRow) {
  const outcome = outcomeOf(run)
  const rows = await db
    .select({ outcome, count: sql<number>`count(*)::int` })
    .from(sourceImportItem)
    .where(and(eq(sourceImportItem.importId, importId), dealtWithBy(run)))
    /** By its place: the same expression written again would have parameters of its own. */
    .groupBy(sql`1`)
  return rows
}

/** The listing an admin can confirm: the latest one, and only if it got to its end. */
async function confirmableListing(row: GleanImportRow): Promise<string | null> {
  const latest = await latestRun(row.id, ne(sourceImportRun.trigger, 'retry'))
  const hasListed = readDiscoveryState(row.discoveryState)[SECTION] !== undefined
  return hasListed && latest?.run.status === 'completed' ? latest.run.id : null
}

export async function readOrganizationLinks(actor: GleanImportActor) {
  const [blocked, row] = await Promise.all([blockOf(actor), readImport(actor)])
  if (!row) return { blocked, run: null, last: null, listing: null }
  const [going, last, listing] = await Promise.all([
    latestRun(row.id, runUnfinished),
    lastImport(row.id),
    confirmableListing(row),
  ])
  return {
    blocked,
    run: going,
    last: last && { ...last, outcomes: await countOutcomes(row.id, last.run) },
    listing,
  }
}

type ItemRow = Awaited<ReturnType<typeof listItems>>['data'][number]

const aliasOf = ({ title }: ItemRow) => title.replace(/^go\//, '')

/** The Sim links these items became, by their IDs, with who owns each now. */
async function simLinksOf(organizationId: string, rows: ItemRow[]) {
  const ids = rows.flatMap(({ simObjectId }) => simObjectId ?? [])
  if (ids.length === 0) return new Map()
  const found = await db
    .select({ link: simLink, owner: { userId: user.id, name: user.name } })
    .from(simLink)
    .leftJoin(user, eq(user.id, simLink.createdBy))
    .where(and(eq(simLink.organizationId, organizationId), inArray(simLink.id, ids)))
  return new Map(found.map(({ link, owner }) => [link.id, { ...link, owner }] as const))
}

/** The links that have these names in Sim, by normalized name. Only compared, never shown. */
async function linksNamed(organizationId: string, rows: ItemRow[]) {
  const names = [...new Set(rows.map((row) => normalizeSimLinkName(aliasOf(row))))]
  if (names.length === 0) return new Map()
  const found = await db
    .select({
      id: simLink.id,
      normalizedName: simLink.normalizedName,
      url: simLink.url,
      defaultUrl: simLink.defaultUrl,
    })
    .from(simLink)
    .where(and(eq(simLink.organizationId, organizationId), inArray(simLink.normalizedName, names)))
  return new Map(found.map((link) => [link.normalizedName, link] as const))
}

/** Why confirming a link would not bring it, as Sim is now. */
interface LinkProblem {
  reason: 'already_in_sim' | 'name_conflict' | 'rejected' | 'edited_in_sim' | 'deleted_in_sim'
  detail: string | null
}

/**
 * One page of the links there are to add, newest first: those not in Sim yet, and those Glean has
 * changed since. Each says who it will belong to, or belongs to, and what is in its way.
 */
export async function listLinksToAdd(actor: GleanImportActor, cursorKeys?: CursorKey[]) {
  const { organizationId } = actor
  /** In Sim at this version, or left there as someone changed it. */
  const isDone = and(
    eq(sourceImportItem.status, 'imported'),
    sql`${sourceImportItem.handledVersionKey} IS NOT DISTINCT FROM ${sourceImportItem.versionKey}`,
    sql`(${itemMayBeRetried}) IS NOT TRUE`
  )
  const { data, nextCursorKeys } = await listItems(actor, {
    section: SECTION,
    cursorKeys,
    where: and(itemLive, sql`(${isDone}) IS NOT TRUE`),
  })
  const facts = new Map(data.map((row) => [row.id, readListedLinkFacts(row.previewNotes)]))
  const emails = [...facts.values()].flatMap(({ creatorEmail }) => creatorEmail ?? [])
  const [creators, own, named] = await Promise.all([
    findCreators(db, organizationId, emails),
    simLinksOf(organizationId, data),
    linksNamed(organizationId, data),
  ])
  const links = data.map((row) => {
    const { creatorEmail = null, defaultUrl = null } = facts.get(row.id) ?? {}
    const url = row.sourceUrl ?? ''
    const existing = row.simObjectId ? own.get(row.simObjectId) : undefined
    const problem = (): LinkProblem | null => {
      if (row.simObjectId && !existing) return { reason: 'deleted_in_sim', detail: null }
      if (existing && revisionOf(existing) !== row.simRevision) {
        return { reason: 'edited_in_sim', detail: null }
      }
      const wanted = toSimLinkFields({
        alias: aliasOf(row),
        ...(isVariableSimLinkUrl(url)
          ? { urlTemplate: url, destinationUrl: defaultUrl ?? undefined }
          : { destinationUrl: url }),
        unlisted: false,
        editableByEveryone: false,
      })
      if (wanted.refusal) return { reason: 'rejected', detail: wanted.refusal.detail }
      const taken = named.get(normalizeSimLinkName(wanted.fields.name))
      if (!taken || taken.id === row.simObjectId) return null
      const isSame = !existing && leadsToTheSame(taken, wanted.fields)
      return { reason: isSame ? 'already_in_sim' : 'name_conflict', detail: null }
    }
    /** Null is the admin who confirms it, unless it is in Sim and has lost its owner. */
    const owner: LinkOwner | null = existing
      ? existing.owner
      : ((creatorEmail && creators.get(creatorEmail)) ?? null)
    return {
      id: row.id,
      name: row.title,
      url,
      defaultUrl,
      selected: row.selected,
      isInSim: existing !== undefined,
      owner,
      problem: problem(),
    }
  })
  return { links, nextCursorKeys }
}

/** One page of what became of the links the latest import was for. */
export async function listLinkResults(actor: GleanImportActor, cursorKeys?: CursorKey[]) {
  const row = await readImport(actor)
  const last = row && (await lastImport(row.id))
  if (!last) return { links: [], nextCursorKeys: null }
  const { data, nextCursorKeys } = await listItems(actor, {
    section: SECTION,
    cursorKeys,
    where: dealtWithBy(last.run),
  })
  const ids = data.map(({ id }) => id)
  const [own, outcomes] = await Promise.all([
    simLinksOf(actor.organizationId, data),
    ids.length === 0
      ? []
      : db
          .select({ id: sourceImportItem.id, outcome: outcomeOf(last.run) })
          .from(sourceImportItem)
          .where(inArray(sourceImportItem.id, ids)),
  ])
  const outcomeById = new Map(outcomes.map(({ id, outcome }) => [id, outcome]))
  return {
    links: data.map((item) => ({
      id: item.id,
      name: item.title,
      url: item.sourceUrl ?? '',
      outcome: outcomeById.get(item.id) ?? 'failed',
      detail: item.detail,
      owner: (item.simObjectId && own.get(item.simObjectId)?.owner) || null,
    })),
    nextCursorKeys,
  }
}
