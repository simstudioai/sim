import { db } from '@sim/db'
import { member, sourceImport, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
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
import { acquireSharedOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import { IMPORT_SOURCE, tally } from '@/lib/glean/import/conditions'
import { turnedOff } from '@/lib/glean/import/errors'
import { GLEAN_IMPORT_NOTICE_EVENT, type GleanImportNotice } from '@/lib/glean/import/events'
import { GLEAN_IMPORT_PAGE_SIZE, type GleanAdoptionState } from '@/lib/glean/import/ledger'
import { holdSettings, readSettings } from '@/lib/glean/import/settings'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'

/** A person is reminded at most this often, whoever asks. */
const REMIND_EVERY_MS = 3 * 24 * 60 * 60_000
/** People reminded by one request, in one transaction. No more emails can be owed at once. */
const REMIND_BATCH_SIZE = 1_000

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
        remindable: tally(isToRemind(remindedBeforeAt(new Date()))),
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
    .limit(GLEAN_IMPORT_PAGE_SIZE + 1)
  return keysetPage(keys, rows, GLEAN_IMPORT_PAGE_SIZE)
}

/**
 * How far these members have come, by their user ID, for the organization's adoption export. Null
 * wherever the adoption page shows nothing of it either. Counts only, as everywhere an admin looks.
 */
export async function readAdoptionByMember(
  organizationId: string,
  userIds: string[]
): Promise<Record<string, GleanAdoptionMember> | null> {
  if (!(await isKnowledgeMemberAccessAvailable({ organizationId }))) return null
  const settings = await readSettings(organizationId)
  if (!settings) return null
  const rows = await membersWithImports(
    and(eq(member.organizationId, organizationId), inArray(member.userId, userIds))
  )
  const isShown =
    settings.enabled || rows.some((row) => row.connectedAt !== null || row.firstImportedAt !== null)
  return isShown ? Object.fromEntries(rows.map((row) => [row.userId, row])) : null
}

/**
 * Reminds the next batch of members who have not imported yet and were not reminded in the last few
 * days. Marking a person reminded and owing them the email are one step, so nobody is marked without
 * getting it, and asking again goes on from there. Several admins asking at once go one by one.
 */
export async function remindMembers(
  organizationId: string,
  now = new Date()
): Promise<{ reminded: number; skipped: number; hasMore: boolean }> {
  const remindedBefore = remindedBeforeAt(now)
  return db.transaction(async (tx) => {
    const settings = await holdSettings(tx, organizationId, 'update')
    if (!settings?.enabled) throw turnedOff()
    // Keeps everyone found here a member until they are written down as reminded.
    await acquireSharedOrganizationMutationLock(tx, organizationId)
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
    const due = await tx
      .select({ userId: member.userId })
      .from(member)
      .leftJoin(sourceImport, ofMember)
      .where(and(eq(member.organizationId, organizationId), isToRemind(remindedBefore)))
      .orderBy(asc(member.userId))
      .limit(REMIND_BATCH_SIZE + 1)
    const people = due.slice(0, REMIND_BATCH_SIZE)
    if (people.length > 0) {
      await tx
        .insert(sourceImport)
        .values(
          people.map(({ userId }) => ({
            id: generateId(),
            organizationId,
            userId,
            source: IMPORT_SOURCE,
            lastRemindedAt: now,
            createdAt: now,
            updatedAt: now,
          }))
        )
        .onConflictDoUpdate({
          target: [sourceImport.organizationId, sourceImport.userId, sourceImport.source],
          set: { lastRemindedAt: now, updatedAt: now },
        })
      await enqueueOutboxEvents<GleanImportNotice>(
        tx,
        GLEAN_IMPORT_NOTICE_EVENT,
        people.map(({ userId }) => ({ kind: 'reminder', organizationId, userId }))
      )
    }
    return { reminded: people.length, skipped: recent, hasMore: due.length > REMIND_BATCH_SIZE }
  })
}
