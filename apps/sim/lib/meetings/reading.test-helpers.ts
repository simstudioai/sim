import { db } from '@sim/db'
import {
  meeting,
  meetingAttendee,
  meetingNote,
  meetingSegment,
  meetingShare,
  meetingSummary,
  member,
  organization,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'

interface MeetingFixture {
  title?: string
  startedAt?: Date
  lines?: string[]
  summary?: { gist: string; body: string }
  notes?: string
  invite?: string
  attendees?: string[]
  sharedWith?: string[]
}

/** An organization with people and meetings, removed again by `cleanUp`. */
export async function meetingOrganization() {
  const organizationId = generateId()
  const users: string[] = []
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: 'Meetings fixture',
    createdAt: new Date(),
  })

  const fixture = {
    organizationId,
    async person(): Promise<string> {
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
      await db
        .insert(member)
        .values({ id: generateId(), organizationId, userId: id, role: 'member' })
      return id
    },
    async meeting(ownerUserId: string, values: MeetingFixture = {}): Promise<string> {
      const id = generateId()
      const startedAt = values.startedAt ?? new Date()
      await db.insert(meeting).values({
        id,
        ownerUserId,
        organizationId,
        title: values.title ?? 'Untitled',
        status: 'ready',
        startedAt,
        lastHeartbeatAt: startedAt,
        timeZone: 'UTC',
        recorderDeviceId: 'mac',
        sttModel: 'test',
        ...(values.invite
          ? {
              calendarEvent: {
                provider: 'google' as const,
                calendarId: 'c',
                eventId: 'e',
                scheduledStart: startedAt.toISOString(),
                scheduledEnd: startedAt.toISOString(),
                description: values.invite,
              },
            }
          : {}),
      })
      await fixture.say(id, values.lines ?? [])
      if (values.summary)
        await db
          .insert(meetingSummary)
          .values({ meetingId: id, ...values.summary, model: 'test', generatedAt: new Date() })
      if (values.notes)
        await db.insert(meetingNote).values({ meetingId: id, content: values.notes })
      if (values.attendees?.length)
        await db
          .insert(meetingAttendee)
          .values(values.attendees.map((email) => ({ meetingId: id, email })))
      if (values.sharedWith?.length)
        await db
          .insert(meetingShare)
          .values(values.sharedWith.map((userId) => ({ meetingId: id, userId })))
      return id
    },
    async say(meetingId: string, lines: string[], from = 0): Promise<void> {
      if (!lines.length) return
      await db.insert(meetingSegment).values(
        lines.map((text, index) => ({
          meetingId,
          seq: from + index,
          capture: 1,
          kind: 'speech' as const,
          track: 'others' as const,
          text,
          startMs: (from + index) * 1_000,
          endMs: (from + index) * 1_000 + 500,
        }))
      )
    },
    async cleanUp(): Promise<void> {
      await db.delete(organization).where(eq(organization.id, organizationId))
      if (users.length) await db.delete(user).where(inArray(user.id, users))
    },
  }
  return fixture
}
export type MeetingOrganization = Awaited<ReturnType<typeof meetingOrganization>>
