import { db } from '@sim/db'
import { simLink, user } from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { escapeLikePattern } from '@sim/utils/string'
import { and, asc, desc, eq, gt, ilike, like, lt, or, type SQL, sql } from 'drizzle-orm'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  normalizeSimLinkName,
  type SimLinkFields,
  type SimLinkSort,
  stripSimLinkPrefix,
} from '@/lib/sim-links/validation'
import type { SortDirection } from '@/lib/url-state'

const PAGE_SIZE = 50

export interface SimLinkRecord {
  id: string
  name: string
  normalizedName: string
  url: string
  defaultUrl: string | null
  description: string | null
  unlisted: boolean
  restrictEdit: boolean
  visitCount: number
  createdBy: { id: string; name: string; image: string | null } | null
  updatedAt: Date
}

/** A link as whoever may change it finds it, and its creator. */
export type LockedSimLink = SimLinkFields & { createdBy: string | null }

export interface SimLinkViewer {
  userId: string
  isAdmin: boolean
}

const recordColumns = {
  id: simLink.id,
  name: simLink.name,
  normalizedName: simLink.normalizedName,
  url: simLink.url,
  defaultUrl: simLink.defaultUrl,
  description: simLink.description,
  unlisted: simLink.unlisted,
  restrictEdit: simLink.restrictEdit,
  visitCount: simLink.visitCount,
  updatedAt: simLink.updatedAt,
  creatorId: user.id,
  creatorName: user.name,
  creatorImage: user.image,
}

function selectRecords(executor: DbOrTx) {
  return executor.select(recordColumns).from(simLink).leftJoin(user, eq(user.id, simLink.createdBy))
}

function toRecord({
  creatorId,
  creatorName,
  creatorImage,
  ...row
}: Awaited<ReturnType<typeof selectRecords>>[number]): SimLinkRecord {
  return {
    ...row,
    createdBy:
      creatorId && creatorName ? { id: creatorId, name: creatorName, image: creatorImage } : null,
  }
}

/**
 * The links `viewer` may browse: pages by name in either direction, or by visits as a single
 * page, since a cursor over live visit counts would skip links that gain visits between pages.
 * Unlisted links are listed only to their creator and organization admins.
 */
export async function listSimLinks(
  organizationId: string,
  viewer: SimLinkViewer,
  {
    search,
    url,
    cursor,
    sort = 'name',
    dir = sort === 'popular' ? 'desc' : 'asc',
  }: { search?: string; url?: string; cursor?: string; sort?: SimLinkSort; dir?: SortDirection }
): Promise<{ links: SimLinkRecord[]; nextCursor: string | null }> {
  const [order, after] = dir === 'asc' ? ([asc, gt] as const) : ([desc, lt] as const)
  const conditions: (SQL | undefined)[] = [eq(simLink.organizationId, organizationId)]
  if (!viewer.isAdmin) {
    conditions.push(or(eq(simLink.unlisted, false), eq(simLink.createdBy, viewer.userId)))
  }
  if (url) conditions.push(eq(simLink.url, url))
  const query = search && stripSimLinkPrefix(search.trim())
  if (query) {
    const pattern = `%${escapeLikePattern(query)}%`
    // Names hold no spaces, so a typed phrase like `team handbook` still finds `team-handbook`.
    const normalized = normalizeSimLinkName(query).replace(/\s+/g, '')
    conditions.push(
      or(
        ilike(simLink.url, pattern),
        ilike(simLink.description, pattern),
        normalized ? ilike(simLink.normalizedName, `%${escapeLikePattern(normalized)}%`) : undefined
      )
    )
  }
  if (sort === 'popular') {
    const rows = await selectRecords(db)
      .where(and(...conditions))
      .orderBy(order(simLink.visitCount), asc(simLink.normalizedName))
      .limit(PAGE_SIZE)
    return { links: rows.map(toRecord), nextCursor: null }
  }
  if (cursor) conditions.push(after(simLink.normalizedName, cursor))
  const rows = await selectRecords(db)
    .where(and(...conditions))
    .orderBy(order(simLink.normalizedName))
    .limit(PAGE_SIZE + 1)
  const links = rows.slice(0, PAGE_SIZE).map(toRecord)
  return {
    links,
    nextCursor: rows.length > PAGE_SIZE ? (links.at(-1)?.normalizedName ?? null) : null,
  }
}

export async function getSimLink(
  tx: DbOrTx,
  organizationId: string,
  id: string
): Promise<SimLinkRecord | null> {
  const [row] = await selectRecords(tx)
    .where(and(eq(simLink.organizationId, organizationId), eq(simLink.id, id)))
    .limit(1)
  return row ? toRecord(row) : null
}

const SUGGESTION_LIMIT = 6

/**
 * Listed links whose name contains `typedName` (normalized), names starting with it first and then
 * most visited; the most visited overall when it is empty. Unlisted links never appear: suggesting
 * is browsing.
 */
export async function suggestSimLinks(
  organizationId: string,
  typedName: string
): Promise<{ name: string; description: string | null; url: string }[]> {
  const pattern = escapeLikePattern(typedName)
  return db
    .select({ name: simLink.name, description: simLink.description, url: simLink.url })
    .from(simLink)
    .where(
      and(
        eq(simLink.organizationId, organizationId),
        eq(simLink.unlisted, false),
        typedName ? like(simLink.normalizedName, `%${pattern}%`) : undefined
      )
    )
    .orderBy(
      desc(sql`${simLink.normalizedName} like ${`${pattern}%`}`),
      desc(simLink.visitCount),
      asc(simLink.normalizedName)
    )
    .limit(SUGGESTION_LIMIT)
}

/** The destination a typed name leads to, matched case- and punctuation-insensitively. */
export async function findSimLinkDestination(
  organizationId: string,
  name: string,
  executor: DbOrTx = db
): Promise<{ id: string; name: string; url: string; defaultUrl: string | null } | null> {
  const [row] = await executor
    .select({
      id: simLink.id,
      name: simLink.name,
      url: simLink.url,
      defaultUrl: simLink.defaultUrl,
    })
    .from(simLink)
    .where(
      and(
        eq(simLink.organizationId, organizationId),
        eq(simLink.normalizedName, normalizeSimLinkName(name))
      )
    )
    .limit(1)
  return row ?? null
}

/** Counts a redirect. Visits never change `updated_at`, which tracks edits. */
export async function recordSimLinkVisit(organizationId: string, id: string): Promise<void> {
  await db
    .update(simLink)
    .set({ visitCount: sql`${simLink.visitCount} + 1`, lastVisitedAt: new Date() })
    .where(and(eq(simLink.organizationId, organizationId), eq(simLink.id, id)))
}

/** Locks a link for the rest of `tx`, so a change is judged against what it is now. */
export async function lockSimLink(
  tx: DbTransaction,
  organizationId: string,
  id: string
): Promise<LockedSimLink | null> {
  const [row] = await tx
    .select({
      name: simLink.name,
      url: simLink.url,
      defaultUrl: simLink.defaultUrl,
      description: simLink.description,
      unlisted: simLink.unlisted,
      restrictEdit: simLink.restrictEdit,
      createdBy: simLink.createdBy,
    })
    .from(simLink)
    .where(and(eq(simLink.organizationId, organizationId), eq(simLink.id, id)))
    .for('update')
  return row ?? null
}

const newSimLink = (organizationId: string, createdBy: string, fields: SimLinkFields) => ({
  id: generateId(),
  organizationId,
  createdBy,
  normalizedName: normalizeSimLinkName(fields.name),
  ...fields,
})

/** Adds a link unless its name is taken, which is answered with null and leaves `tx` usable. */
export async function insertSimLinkIfFree(
  tx: DbTransaction,
  organizationId: string,
  createdBy: string,
  fields: SimLinkFields,
  createdAt?: Date
): Promise<string | null> {
  const [row] = await tx
    .insert(simLink)
    .values({ ...newSimLink(organizationId, createdBy, fields), createdAt })
    .onConflictDoNothing({ target: [simLink.organizationId, simLink.normalizedName] })
    .returning({ id: simLink.id })
  return row?.id ?? null
}

export async function insertSimLink(
  tx: DbTransaction,
  organizationId: string,
  createdBy: string,
  fields: SimLinkFields
): Promise<string> {
  const values = newSimLink(organizationId, createdBy, fields)
  await tx.insert(simLink).values(values)
  return values.id
}

export async function updateSimLink(
  tx: DbTransaction,
  organizationId: string,
  id: string,
  fields: SimLinkFields
): Promise<void> {
  await tx
    .update(simLink)
    .set({ ...fields, normalizedName: normalizeSimLinkName(fields.name), updatedAt: new Date() })
    .where(and(eq(simLink.organizationId, organizationId), eq(simLink.id, id)))
}

/** Changes a link unless its new name is taken, which is answered with false and changes nothing. */
export async function updateSimLinkIfFree(
  tx: DbTransaction,
  organizationId: string,
  id: string,
  fields: SimLinkFields
): Promise<boolean> {
  try {
    await tx.transaction((savepoint) => updateSimLink(savepoint, organizationId, id, fields))
    return true
  } catch (error) {
    if (getPostgresErrorCode(error) === '23505') return false
    throw error
  }
}

export async function deleteSimLink(
  tx: DbTransaction,
  organizationId: string,
  id: string
): Promise<void> {
  await tx
    .delete(simLink)
    .where(and(eq(simLink.organizationId, organizationId), eq(simLink.id, id)))
}
