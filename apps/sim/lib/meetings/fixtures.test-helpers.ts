import { db } from '@sim/db'
import {
  auditLog,
  type DataRetentionSettings,
  meeting,
  meetingSegment,
  member,
  organization,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { expect, vi } from 'vitest'
import { OUTBOX_HANDLER_GROUPS } from '@/lib/core/outbox/handlers'
import { type OutboxHandlerRegistry, processOutboxEventById } from '@/lib/core/outbox/service'

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const ago = (ms: number) => new Date(Date.now() - ms)
export const as = (userId: string) => createSessionPrincipal({ userId })

const organizations: string[] = []
const users: string[] = []

export async function addOrganization(settings?: DataRetentionSettings): Promise<string> {
  const id = generateId()
  organizations.push(id)
  await db.insert(organization).values({
    id,
    slug: id,
    name: 'Meetings fixture',
    createdAt: new Date(),
    dataRetentionSettings: settings,
  })
  return id
}

export async function addMember(
  organizationId: string,
  role: 'member' | 'owner' = 'member'
): Promise<string> {
  const id = generateId()
  users.push(id)
  await db.insert(user).values({
    id,
    name: `Person ${id}`,
    email: `${id}@example.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(member).values({ id: generateId(), organizationId, userId: id, role })
  return id
}

/** Removes everything added, and whatever hangs off it. */
export async function removeFixtures(): Promise<void> {
  await db.delete(organization).where(inArray(organization.id, organizations.splice(0)))
  const added = users.splice(0)
  await db.delete(auditLog).where(inArray(auditLog.actorId, added))
  await db.delete(user).where(inArray(user.id, added))
}

export async function addMeeting(
  owner: { userId: string; organizationId: string },
  values: Partial<typeof meeting.$inferInsert> = {},
  lines = 0
): Promise<string> {
  const id = generateId()
  const startedAt = values.startedAt ?? new Date()
  await db.insert(meeting).values({
    id,
    ownerUserId: owner.userId,
    organizationId: owner.organizationId,
    title: 'Standup',
    timeZone: 'UTC',
    recorderDeviceId: 'mac-1',
    sttModel: 'test',
    status: 'ready',
    startedAt,
    lastHeartbeatAt: startedAt,
    ...values,
  })
  if (lines > 0) {
    await db.insert(meetingSegment).values(
      Array.from({ length: lines }, (_, seq) => ({
        meetingId: id,
        seq,
        capture: 1,
        kind: 'speech' as const,
        track: 'me' as const,
        text: `line ${seq}`,
        startMs: seq,
        endMs: seq,
      }))
    )
  }
  return id
}

export async function meetingRow(id: string) {
  const [row] = await db.select().from(meeting).where(eq(meeting.id, id))
  return row
}

export const backdate = (id: string, values: Partial<typeof meeting.$inferInsert>) =>
  db.update(meeting).set(values).where(eq(meeting.id, id))

export const lineCount = (id: string) => db.$count(meetingSegment, eq(meetingSegment.meetingId, id))

/** Waits until a query in this database, one that starts so, is held up by another's lock. */
export const waitForBlockedQuery = (start = '') =>
  vi.waitFor(
    async () => {
      const [{ waiting }] = await db.execute<{ waiting: number }>(
        sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND starts_with(query, ${start})`
      )
      expect(waiting).toBeGreaterThan(0)
    },
    { timeout: 10_000 }
  )

/** The outbox events of one type whose payload has this value. */
export const outboxEvents = (eventType: string, key: string, value: string) =>
  db
    .select()
    .from(outboxEvent)
    .where(
      and(eq(outboxEvent.eventType, eventType), sql`${outboxEvent.payload} ->> ${key} = ${value}`)
    )
    .orderBy(outboxEvent.createdAt)

/** Runs an event as the outbox worker would. */
export async function deliver(eventId: string, eventType: string) {
  const group = OUTBOX_HANDLER_GROUPS.find(({ events }) => events.includes(eventType))
  const handlers: OutboxHandlerRegistry = group ? await group.load() : {}
  return processOutboxEventById(eventId, handlers)
}
