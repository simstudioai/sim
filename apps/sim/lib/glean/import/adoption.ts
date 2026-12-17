import { db } from '@sim/db'
import { member, sourceImport, user } from '@sim/db/schema'
import {
  and,
  asc,
  count,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import {
  type CursorKey,
  type KeysetKey,
  keysetOrderBy,
  keysetPage,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import { IMPORT_SOURCE } from '@/lib/glean/import/conditions'
import { turnedOff } from '@/lib/glean/import/errors'
import { GLEAN_IMPORT_NOTICE_EVENT, type GleanImportNotice } from '@/lib/glean/import/events'
import { lockImport } from '@/lib/glean/import/runs'
import { readSettings } from '@/lib/glean/import/settings'

const PAGE_SIZE = 50
/** A person is reminded at most this often, whoever asks. */
const REMIND_EVERY_MS = 3 * 24 * 60 * 60_000
/** People reminded by one request that names nobody. Each is a transaction of their own. */
const REMIND_BATCH_SIZE = 200

export type GleanAdoptionState = 'not_started' | 'connected' | 'imported'

/** How far each current member has come. Counts and dates only: an admin never sees an item. */
const columns = {
  userId: user.id,
  name: user.name,
  email: user.email,
  connectedAt: sourceImport.connectedAt,
  firstImportedAt: sourceImport.firstImportedAt,
  lastImportAt: sourceImport.lastRunCompletedAt,
  importedCount: sql<number>`coalesce(${sourceImport.importedCount}, 0)`,
  failedCount: sql<number>`coalesce(${sourceImport.failedCount}, 0)`,
  keepImporting: sql<boolean>`coalesce(${sourceImport.keepImporting} AND ${sourceImport.firstImportedAt} IS NOT NULL, false)`,
  lastRemindedAt: sourceImport.lastRemindedAt,
} as const

const ofMember = and(
  eq(sourceImport.organizationId, member.organizationId),
  eq(sourceImport.userId, member.userId),
  eq(sourceImport.source, IMPORT_SOURCE)
)

const membersWithImports = (where: SQL | undefined) =>
  db
    .select(columns)
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(sourceImport, ofMember)
    .where(where)

export type GleanAdoptionMember = Awaited<ReturnType<typeof membersWithImports>>[number]

const keys = [
  textKey(user.name, (row) => row.name),
  textKey(user.id, (row) => row.userId),
] as const satisfies readonly KeysetKey<{ name: string; userId: string }>[]

export function adoptionStateOf(
  row: Pick<GleanAdoptionMember, 'connectedAt' | 'firstImportedAt'>
): GleanAdoptionState {
  if (row.firstImportedAt) return 'imported'
  return row.connectedAt ? 'connected' : 'not_started'
}

function inState(state: GleanAdoptionState): SQL | undefined {
  switch (state) {
    case 'imported':
      return isNotNull(sourceImport.firstImportedAt)
    case 'connected':
      return and(isNotNull(sourceImport.connectedAt), isNull(sourceImport.firstImportedAt))
    case 'not_started':
      return and(isNull(sourceImport.connectedAt), isNull(sourceImport.firstImportedAt))
  }
}

/** Yet to import, and not reminded since. */
const isToRemind = (remindedBefore: Date) =>
  and(
    isNull(sourceImport.firstImportedAt),
    or(isNull(sourceImport.lastRemindedAt), lte(sourceImport.lastRemindedAt, remindedBefore))
  )

const remindedBeforeAt = (now: Date) => new Date(now.getTime() - REMIND_EVERY_MS)

export async function readAdoption(organizationId: string) {
  const [settings, [totals]] = await Promise.all([
    readSettings(organizationId),
    db
      .select({
        members: count(),
        connected: count(sourceImport.connectedAt),
        imported: count(sourceImport.firstImportedAt),
        remindable: sql<number>`count(*) FILTER (WHERE ${isToRemind(remindedBeforeAt(new Date()))})::int`,
      })
      .from(member)
      .leftJoin(sourceImport, ofMember)
      .where(eq(member.organizationId, organizationId)),
  ])
  return {
    ...totals,
    enabled: settings?.enabled ?? false,
  }
}

/** One page of the organization's members, by name. */
export async function listAdoptionMembers(
  organizationId: string,
  { state, cursorKeys }: { state?: GleanAdoptionState; cursorKeys?: CursorKey[] }
) {
  const rows = await membersWithImports(
    and(
      eq(member.organizationId, organizationId),
      state && inState(state),
      resumeKeyset(keys, cursorKeys, 'asc')
    )
  )
    .orderBy(...keysetOrderBy(keys, 'asc'))
    .limit(PAGE_SIZE + 1)
  return keysetPage(keys, rows, PAGE_SIZE)
}

const STATE_LABELS: Record<GleanAdoptionState, string> = {
  not_started: 'Not started',
  connected: 'Started',
  imported: 'Imported',
}

/**
 * What the organization's adoption export says of these members' imports, as columns to add to it;
 * null where no admin has saved any import settings. Counts only, as everywhere an admin looks.
 */
export async function readAdoptionColumns(
  organizationId: string,
  userIds: string[]
): Promise<{ headers: string[]; cellsOf: (userId: string) => string[] } | null> {
  if (!(await readSettings(organizationId))) return null
  const rows =
    userIds.length === 0
      ? []
      : await membersWithImports(
          and(eq(member.organizationId, organizationId), inArray(member.userId, userIds))
        )
  const byUser = new Map(rows.map((row) => [row.userId, row]))
  return {
    headers: [
      'Glean import',
      'Last Glean import (UTC)',
      'Imported from Glean',
      'Failed to import from Glean',
    ],
    cellsOf(userId) {
      const row = byUser.get(userId)
      if (!row) return ['', '', '', '']
      return [
        STATE_LABELS[adoptionStateOf(row)],
        row.lastImportAt?.toISOString() ?? '',
        String(row.importedCount),
        String(row.failedCount),
      ]
    },
  }
}

/** The next members to remind, and how many of those yet to import were reminded too recently. */
async function membersToRemind(organizationId: string, remindedBefore: Date) {
  /** One snapshot, so someone another admin reminds in between is not counted on both sides. */
  const { due, recent } = await db.transaction(
    async (tx) => {
      const due = await tx
        .select({ userId: member.userId })
        .from(member)
        .leftJoin(sourceImport, ofMember)
        .where(and(eq(member.organizationId, organizationId), isToRemind(remindedBefore)))
        .orderBy(asc(member.userId))
        .limit(REMIND_BATCH_SIZE + 1)
      const [{ recent }] = await tx
        .select({ recent: count() })
        .from(member)
        .leftJoin(sourceImport, ofMember)
        .where(
          and(
            eq(member.organizationId, organizationId),
            isNull(sourceImport.firstImportedAt),
            gt(sourceImport.lastRemindedAt, remindedBefore)
          )
        )
      return { due, recent }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  )
  return {
    userIds: due.slice(0, REMIND_BATCH_SIZE).map(({ userId }) => userId),
    recent,
    hasMore: due.length > REMIND_BATCH_SIZE,
  }
}

/**
 * Reminds members who have not imported yet: the named ones, or the next batch of all of them.
 * Someone who has, who was reminded in the last few days, or who is not a member, is left alone.
 * Marking a person reminded and owing them the email are one step, so nobody is marked without
 * getting it, and asking again goes on from there.
 */
export async function remindMembers(
  organizationId: string,
  userIds?: string[],
  now = new Date()
): Promise<{ reminded: number; skipped: number; hasMore: boolean }> {
  const settings = await readSettings(organizationId)
  if (!settings?.enabled) throw turnedOff()
  const remindedBefore = remindedBeforeAt(now)
  const next = userIds ? null : await membersToRemind(organizationId, remindedBefore)
  const people = next?.userIds ?? [...new Set(userIds)]
  let reminded = 0
  for (const userId of people) {
    const sent = await remindOne({ organizationId, userId }, remindedBefore, now)
    if (sent) reminded++
  }
  return {
    reminded,
    skipped: people.length - reminded + (next?.recent ?? 0),
    hasMore: next?.hasMore ?? false,
  }
}

async function remindOne(
  person: { organizationId: string; userId: string },
  remindedBefore: Date,
  now: Date
): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      const { row } = await lockImport(tx, person, now)
      if (row.firstImportedAt) return false
      if (row.lastRemindedAt && row.lastRemindedAt > remindedBefore) return false
      await tx
        .update(sourceImport)
        .set({ lastRemindedAt: now, updatedAt: now })
        .where(eq(sourceImport.id, row.id))
      await enqueueOutboxEvents<GleanImportNotice>(tx, GLEAN_IMPORT_NOTICE_EVENT, [
        { kind: 'reminder', ...person },
      ])
      return true
    })
  } catch (error) {
    if (error instanceof OrganizationMembershipNotFoundError) return false
    throw error
  }
}
