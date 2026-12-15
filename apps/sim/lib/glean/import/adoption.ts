import { db } from '@sim/db'
import { gleanImport, member, user } from '@sim/db/schema'
import { and, count, eq, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm'
import {
  type CursorKey,
  type KeysetKey,
  keysetOrderBy,
  keysetPage,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import { GLEAN_IMPORT_NOTICE_EVENT, type GleanImportNotice } from '@/lib/glean/import/events'
import { lockImport } from '@/lib/glean/import/runs'
import { readSettings } from '@/lib/glean/import/settings'

const PAGE_SIZE = 50
/** A person is reminded at most this often, whoever asks. */
const REMIND_EVERY_MS = 3 * 24 * 60 * 60_000

export type GleanAdoptionState = 'not_started' | 'connected' | 'imported'

/** How far each current member has come. Counts and dates only: an admin never sees an item. */
const columns = {
  userId: user.id,
  name: user.name,
  email: user.email,
  connectedAt: gleanImport.connectedAt,
  firstImportedAt: gleanImport.firstImportedAt,
  lastImportAt: gleanImport.lastRunCompletedAt,
  importedCount: sql<number>`coalesce(${gleanImport.importedCount}, 0)`,
  failedCount: sql<number>`coalesce(${gleanImport.failedCount}, 0)`,
  keepImporting: sql<boolean>`coalesce(${gleanImport.keepImporting} AND ${gleanImport.firstImportedAt} IS NOT NULL, false)`,
  lastRemindedAt: gleanImport.lastRemindedAt,
} as const

const membersWithImports = (where: SQL | undefined) =>
  db
    .select(columns)
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(
      gleanImport,
      and(
        eq(gleanImport.organizationId, member.organizationId),
        eq(gleanImport.userId, member.userId)
      )
    )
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
      return isNotNull(gleanImport.firstImportedAt)
    case 'connected':
      return and(isNotNull(gleanImport.connectedAt), isNull(gleanImport.firstImportedAt))
    case 'not_started':
      return and(isNull(gleanImport.connectedAt), isNull(gleanImport.firstImportedAt))
  }
}

export async function readAdoption(organizationId: string) {
  const [settings, [totals]] = await Promise.all([
    readSettings(organizationId),
    db
      .select({
        members: count(),
        connected: count(gleanImport.connectedAt),
        imported: count(gleanImport.firstImportedAt),
      })
      .from(member)
      .leftJoin(
        gleanImport,
        and(
          eq(gleanImport.organizationId, member.organizationId),
          eq(gleanImport.userId, member.userId)
        )
      )
      .where(eq(member.organizationId, organizationId)),
  ])
  return {
    ...totals,
    shutoffAt: settings?.shutoffAt ?? null,
    paused: settings?.pausedAt != null,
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

/** These members' imports, for the adoption export; null where the organization has none set up. */
export async function readAdoptionOf(
  organizationId: string,
  userIds: string[]
): Promise<Map<string, GleanAdoptionMember> | null> {
  if (!(await readSettings(organizationId))) return null
  if (userIds.length === 0) return new Map()
  const rows = await membersWithImports(
    and(eq(member.organizationId, organizationId), inArray(member.userId, userIds))
  )
  return new Map(rows.map((row) => [row.userId, row]))
}

/**
 * Reminds members who have not imported yet. Someone who has, who was reminded in the last few
 * days, or who is not a member, is left alone. Marking a person reminded and owing them the email
 * are one step, so nobody is marked without getting it.
 */
export async function remindMembers(
  organizationId: string,
  userIds: string[],
  now = new Date()
): Promise<{ reminded: number; skipped: number }> {
  const settings = await readSettings(organizationId)
  if (!settings) throw new OrchestrationError('conflict', 'Importing from Glean is not set up')
  if (settings.shutoffAt <= now) {
    throw new OrchestrationError('conflict', 'Glean has shut off, so nothing more can be imported')
  }
  const remindedBefore = new Date(now.getTime() - REMIND_EVERY_MS)
  const people = [...new Set(userIds)]
  let reminded = 0
  for (const userId of people) {
    const sent = await remindOne({ organizationId, userId }, remindedBefore, now)
    if (sent) reminded++
  }
  return { reminded, skipped: people.length - reminded }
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
        .update(gleanImport)
        .set({ lastRemindedAt: now, updatedAt: now })
        .where(eq(gleanImport.id, row.id))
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
