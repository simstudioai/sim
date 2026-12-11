/**
 * Sharing meetings against real PostgreSQL and Redis: who may share with whom, what happens when
 * the recording resumes or someone leaves at the same moment, and what the emails and the audit
 * log give away.
 */
import { db } from '@sim/db'
import {
  auditLog,
  meeting,
  meetingShare,
  meetingSummary,
  member,
  organization,
  permissionGroup,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import type { DbTransaction } from '@/lib/db/types'
import {
  listMeetingShares,
  resendMeetingShareEmail,
  shareMeeting,
  unshareMeeting,
} from '@/lib/meetings/application/shares'
import { getMeeting, listMeetings, resumeMeeting } from '@/lib/meetings/application/use-cases'
import { MEETING_STT_MODEL } from '@/lib/meetings/constants'

vi.hoisted(() => vi.stubEnv('MEETINGS', 'true'))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

const audit = vi.hoisted(() => ({ fail: false }))
vi.mock('@sim/audit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sim/audit')>()
  return {
    ...actual,
    recordAuditOnce: async (...args: Parameters<typeof actual.recordAuditOnce>) => {
      if (audit.fail) throw new Error('connection lost')
      return actual.recordAuditOnce(...args)
    },
  }
})

const { mockSendEmail, mockHasEmailService } = emailMailerMockFns
const MAC = 'mac-1'

let organizationId: string
let owner: string
let colleague: string
let other: string
/** Deleting these takes everything else with them. */
const createdOrganizations: string[] = []
const createdUsers: string[] = []
const createdMeetings: string[] = []

const as = (userId: string) => createSessionPrincipal({ userId })
const emailOf = (userId: string) => `${userId}@example.test`

async function addOrganization(): Promise<string> {
  const id = generateId()
  createdOrganizations.push(id)
  await db
    .insert(organization)
    .values({ id, slug: id, name: 'Meetings fixture', createdAt: new Date() })
  return id
}

async function addMember(memberOf = organizationId): Promise<string> {
  const id = generateId()
  createdUsers.push(id)
  await db.insert(user).values({
    id,
    name: `Person ${id}`,
    email: emailOf(id),
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId: memberOf, userId: id, role: 'member' })
  return id
}

/** A meeting its owner just stopped, unless told otherwise. */
async function addMeeting(values: Partial<typeof meeting.$inferInsert> = {}): Promise<string> {
  const id = generateId()
  createdMeetings.push(id)
  const now = new Date()
  await db.insert(meeting).values({
    id,
    ownerUserId: owner,
    organizationId,
    title: 'Roadmap',
    timeZone: 'UTC',
    recorderDeviceId: MAC,
    sttModel: MEETING_STT_MODEL,
    status: 'processing',
    startedAt: now,
    endedAt: now,
    endedBy: 'owner',
    lastHeartbeatAt: now,
    ...values,
  })
  return id
}

const share = (meetingId: string, userIds = [colleague], userId = owner) =>
  shareMeeting.execute({ principal: as(userId), input: { organizationId, meetingId, userIds } })
const unshare = (meetingId: string, target = colleague, userId = owner) =>
  unshareMeeting.execute({
    principal: as(userId),
    input: { organizationId, meetingId, userId: target },
  })
const resend = (meetingId: string, target = colleague, userId = owner) =>
  resendMeetingShareEmail.execute({
    principal: as(userId),
    input: { organizationId, meetingId, userId: target },
  })
const people = (meetingId: string, userId = owner) =>
  listMeetingShares.execute({ principal: as(userId), input: { organizationId, meetingId } })
const read = (meetingId: string, userId = colleague) =>
  getMeeting.execute({ principal: as(userId), input: { organizationId, meetingId } })

async function sharedWith(meetingId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: meetingShare.userId })
    .from(meetingShare)
    .where(eq(meetingShare.meetingId, meetingId))
  return rows.map((row) => row.userId)
}

async function leave(userId: string) {
  const [membership] = await db.select().from(member).where(eq(member.userId, userId))
  return removeUserFromOrganization({
    userId,
    organizationId,
    memberId: membership.id,
    skipBillingLogic: true,
  })
}

/**
 * Runs `act`, then `next` if there is one, while another transaction holds a lock `act` needs. Each
 * is waiting for a lock before anything moves on, and all of them when the first one is let go.
 */
async function whileHeld<T>(
  hold: (tx: DbTransaction) => Promise<unknown>,
  act: () => Promise<T>,
  next?: () => Promise<unknown>
): Promise<T> {
  const held = createDeferred<void>()
  const release = createDeferred<void>()
  const holder = db.transaction(async (tx) => {
    await hold(tx)
    held.resolve()
    await release.promise
  })
  await held.promise
  const waiting = (count: number) =>
    vi.waitFor(
      async () => {
        const blocked = await db.execute(
          sql`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
        )
        expect(blocked).toHaveLength(count)
      },
      { timeout: 3_000 }
    )
  const acting = Promise.allSettled([act()])
  let following: Promise<unknown> | undefined
  try {
    await waiting(1)
    if (next) {
      following = Promise.allSettled([next()])
      await waiting(2)
    }
  } finally {
    release.resolve()
    await holder
    await following
  }
  const [result] = await acting
  if (result.status === 'rejected') throw result.reason
  return result.value
}

beforeEach(async () => {
  audit.fail = false
  organizationId = await addOrganization()
  owner = await addMember()
  colleague = await addMember()
  other = await addMember()
  mockHasEmailService.mockReset().mockReturnValue(true)
  mockSendEmail.mockReset().mockResolvedValue({ success: true, message: 'sent' })
})

afterEach(async () => {
  await db.delete(auditLog).where(inArray(auditLog.resourceId, createdMeetings.splice(0)))
  await db.delete(organization).where(inArray(organization.id, createdOrganizations.splice(0)))
  await db.delete(user).where(inArray(user.id, createdUsers.splice(0)))
})

afterAll(() => {
  vi.unstubAllEnvs()
})

describe('sharing', () => {
  it('gives people access and emails each of them once', async () => {
    const id = await addMeeting()
    const first = await share(id, [colleague, colleague, other])
    expect(first.people.map((person) => person.userId).sort()).toEqual([colleague, other].sort())
    expect(first.emailFailedFor).toEqual([])
    expect(await read(id)).toMatchObject({ id, isOwner: false })
    await share(id, [colleague])
    expect(mockSendEmail.mock.calls.map(([email]) => email.to).sort()).toEqual(
      [emailOf(colleague), emailOf(other)].sort()
    )
    expect((await people(id)).people).toContainEqual({
      userId: colleague,
      name: `Person ${colleague}`,
      email: emailOf(colleague),
      image: null,
    })
  })

  it.each(['recording', 'paused'] as const)('is refused while %s', async (status) => {
    const id = await addMeeting({ status, endedAt: null, endedBy: null })
    await expect(share(id)).rejects.toMatchObject({ code: 'conflict' })
    expect(await sharedWith(id)).toEqual([])
  })

  it('is refused to everyone but the owner, people it is shared with included', async () => {
    const id = await addMeeting()
    await share(id)
    for (const attempt of [
      () => share(id, [other], colleague),
      () => people(id, colleague),
      () => unshare(id, colleague, colleague),
      () => resend(id, colleague, colleague),
      () => people(id, other),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'not_found' })
    }
    expect(await sharedWith(id)).toEqual([colleague])
  })

  it('is refused for people outside the organization and for the owner, sharing with nobody', async () => {
    const id = await addMeeting()
    const outsider = await addMember(await addOrganization())
    for (const refused of [outsider, generateId(), owner]) {
      await expect(share(id, [colleague, refused])).rejects.toMatchObject({ code: 'validation' })
    }
    expect(await sharedWith(id)).toEqual([])
    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('is refused for a deleted meeting, whose people cannot be listed, removed or emailed', async () => {
    const id = await addMeeting()
    await share(id)
    mockSendEmail.mockClear()
    await db.update(meeting).set({ deletedAt: new Date() }).where(eq(meeting.id, id))
    for (const attempt of [
      () => share(id, [other]),
      () => people(id),
      () => unshare(id),
      () => resend(id),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'not_found' })
    }
    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('ends the recording for good', async () => {
    const id = await addMeeting()
    await share(id)
    await expect(
      resumeMeeting.execute({
        principal: as(owner),
        input: { organizationId, meetingId: id, capture: 2, deviceId: MAC },
      })
    ).rejects.toMatchObject({ reason: 'not_resumable' })
  })

  it('never tells a recipient who else it is shared with', async () => {
    const id = await addMeeting()
    await share(id, [colleague, other])
    const list = await listMeetings.execute({
      principal: as(colleague),
      input: { organizationId, view: 'shared' },
    })
    expect(JSON.stringify([await read(id), list])).not.toContain(other)
    for (const [email] of mockSendEmail.mock.calls) {
      if (email.to === emailOf(colleague)) expect(JSON.stringify(email)).not.toContain(other)
    }
  })
})

describe('sharing at the same moment as', () => {
  it('a resume that gets there first', async () => {
    const id = await addMeeting()
    const attempt = whileHeld(
      (tx) =>
        tx
          .update(meeting)
          .set({ status: 'recording', endedAt: null, endedBy: null, capture: 2 })
          .where(eq(meeting.id, id)),
      () => share(id)
    )
    await expect(attempt).rejects.toMatchObject({ code: 'conflict' })
    expect(await sharedWith(id)).toEqual([])
  })

  it.each([
    ['the recipient leaving first', () => colleague, 'validation'],
    ['the owner leaving first', () => owner, 'not_found'],
  ])('%s', async (_, leaver, code) => {
    const id = await addMeeting()
    const attempt = whileHeld(
      (tx) => tx.delete(member).where(eq(member.userId, leaver())),
      () => share(id)
    )
    await expect(attempt).rejects.toMatchObject({ code })
    expect(await sharedWith(id)).toEqual([])
  })

  it('the recipient leaving just after, leaving no share behind', async () => {
    const id = await addMeeting()
    const left = vi.fn()
    await whileHeld(
      (tx) => tx.select().from(meeting).where(eq(meeting.id, id)).for('update'),
      () => share(id),
      async () => left(await leave(colleague))
    )
    expect(left).toHaveBeenCalledWith(expect.objectContaining({ success: true }))
    expect(await sharedWith(id)).toEqual([])
  })
})

it('an admin it is shared with removing the owner, without either waiting for the other', async () => {
  await db.update(member).set({ role: 'admin' }).where(eq(member.userId, colleague))
  const id = await addMeeting()
  const [membership] = await db.select().from(member).where(eq(member.userId, owner))
  const removal = { userId: owner, organizationId, memberId: membership.id, actorUserId: colleague }
  const sharing = vi.fn()
  const removed = await whileHeld(
    (tx) => tx.select().from(member).where(eq(member.userId, colleague)).for('update'),
    () => removeUserFromOrganization({ ...removal, skipBillingLogic: true }),
    () => share(id).catch(sharing)
  )
  expect(removed).toMatchObject({ success: true })
  expect(sharing).toHaveBeenCalledWith(expect.objectContaining({ code: 'not_found' }))
})

describe('unsharing', () => {
  it('ends access at once, and again without complaint', async () => {
    const id = await addMeeting()
    await share(id, [colleague, other])
    await unshare(id)
    await expect(read(id)).rejects.toMatchObject({ code: 'not_found' })
    expect(await read(id, other)).toMatchObject({ id })
    await expect(unshare(id)).resolves.toEqual({ removed: false })
    await expect(resend(id)).rejects.toMatchObject({ code: 'not_found' })
  })
})

it('ends no access that it could not record', async () => {
  const id = await addMeeting()
  await share(id)
  audit.fail = true
  await expect(unshare(id)).rejects.toThrow('connection lost')
  audit.fail = false
  expect(await sharedWith(id)).toEqual([colleague])
})

describe('email', () => {
  it('that fails leaves the access in place, and can be sent again', async () => {
    const id = await addMeeting()
    mockSendEmail.mockImplementation(async ({ to }) => ({
      success: to !== emailOf(colleague),
      message: '',
    }))
    expect((await share(id, [colleague, other])).emailFailedFor).toEqual([colleague])
    expect(await read(id)).toMatchObject({ id })
    expect(await resend(id)).toEqual({ sent: false })

    mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
    expect(await resend(id)).toEqual({ sent: true })
    expect((await sharedWith(id)).sort()).toEqual([colleague, other].sort())
  })

  it('that cannot be sent to one person is still sent to the rest', async () => {
    const id = await addMeeting()
    mockSendEmail.mockImplementation(async ({ to }) => {
      if (to === emailOf(colleague)) throw new Error('connection lost')
      return { success: true, message: 'sent' }
    })
    expect((await share(id, [colleague, other])).emailFailedFor).toEqual([colleague])
  })

  it('is not claimed to be sent when there is no email service', async () => {
    mockHasEmailService.mockReturnValue(false)
    const id = await addMeeting()
    expect((await share(id)).emailFailedFor).toEqual([colleague])
    expect(await resend(id)).toEqual({ sent: false })
  })

  it('cannot be used to flood someone', async () => {
    const id = await addMeeting()
    for (let round = 0; round < 8; round++) {
      await share(id)
      await unshare(id)
    }
    await share(id)
    const resent = []
    for (let round = 0; round < 4; round++) resent.push((await resend(id)).sent)
    expect(mockSendEmail).toHaveBeenCalledTimes(10)
    expect(resent).toEqual([true, false, false, false])
    expect(await read(id)).toMatchObject({ id })
  })

  it('links to the meeting and gives away nothing said in it', async () => {
    const id = await addMeeting({ status: 'ready' })
    await db.insert(meetingSummary).values({
      meetingId: id,
      gist: 'Secret gist',
      body: 'Secret body',
      model: 'test',
      generatedAt: new Date(),
    })
    await share(id)
    const [[email]] = mockSendEmail.mock.calls
    expect(email.html).toContain(`http://localhost:3000/o/${organizationId}/meetings/${id}"`)
    expect(email.html).toContain(`Person ${owner}`)
    expect(email.html).toContain('Roadmap')
    expect(email.html).not.toContain('Secret')
  })

  it('carries no markup, hidden text, link or header from the title', async () => {
    const id = await addMeeting({
      title: 'Q3\r\nBcc: x@evil.example <img src=x> ‮https://evil.example/login',
    })
    await share(id)
    const [[email]] = mockSendEmail.mock.calls
    expect(email.html).toContain('Q3 Bcc')
    expect(email.html).not.toMatch(/evil\.example|https:\/\/evil|<img src="?x|‮/)
    expect(email.subject).toBe('A meeting was shared with you on Sim')
  })
})

it('audits who gained and lost access, without the meeting’s title', async () => {
  const id = await addMeeting()
  await share(id, [colleague, other])
  await share(id)
  await unshare(id)
  await unshare(id)
  const entries = () =>
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.resourceId, id), eq(auditLog.resourceType, 'meeting')))
  const rows = await entries()
  expect(rows).toHaveLength(3)
  expect(rows.map((row) => row.action).sort()).toEqual([
    'meeting.shared',
    'meeting.shared',
    'meeting.unshared',
  ])
  expect(rows.find((row) => row.action === 'meeting.unshared')).toMatchObject({
    actorId: owner,
    metadata: { targetUserId: colleague, organizationId },
  })
  expect(JSON.stringify(rows)).not.toContain('Roadmap')
})

it('records who gained access before any email is sent', async () => {
  const id = await addMeeting()
  const sending = createDeferred<{ success: boolean; message: string }>()
  mockSendEmail.mockReturnValueOnce(sending.promise)
  const sharing = share(id)
  await vi.waitFor(() => expect(mockSendEmail).toHaveBeenCalled())
  const entries = await db.select().from(auditLog).where(eq(auditLog.resourceId, id))
  expect(entries).toMatchObject([
    {
      action: 'meeting.shared',
      actorId: owner,
      metadata: { targetUserId: colleague, organizationId },
    },
  ])
  sending.resolve({ success: true, message: 'sent' })
  await sharing
})

it('is refused to a member who may not look people up, telling them nothing', async () => {
  await db.insert(permissionGroup).values({
    id: generateId(),
    organizationId,
    name: 'Everyone',
    createdBy: owner,
    isDefault: true,
    config: { hideOrgMemberDirectory: true },
  })
  const id = await addMeeting()
  await expect(share(id)).rejects.toMatchObject({
    name: 'PermissionGroupCapabilityError',
  })
  expect(await sharedWith(id)).toEqual([])
})
