/**
 * The meeting sweeps against real PostgreSQL: abandoned recordings, expired transcripts and purged
 * meetings, at their exact boundaries, when a run stops partway, and what they must leave alone.
 */
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  copilotChats,
  type DataRetentionSettings,
  meeting,
  meetingChat,
  meetingPassage,
  meetingSegment,
  meetingSpeaker,
  meetingSpeakerTurn,
  meetingSummary,
  organization,
  outboxEvent,
} from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_BACKEND_CLEANUP_EVENT } from '@/lib/cleanup/chat-backend-cleanup-event'
import { readMeetingTranscript, restoreMeeting } from '@/lib/meetings/application/use-cases'
import { cleanUpMeetings } from '@/lib/meetings/cleanup'
import {
  addMeeting,
  addMember,
  addOrganization,
  ago,
  as,
  HOUR_MS,
  lineCount,
  meetingRow,
  MINUTE_MS,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import { endAbandonedRecordings } from '@/lib/meetings/recording'

const deletion = vi.hoisted(() => ({ fail: null as null | ((chatId: string) => boolean) }))
vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('COPILOT_API_KEY', 'fixture')
})
vi.mock('@/lib/mothership/chat/deletion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mothership/chat/deletion')>()
  return {
    ...actual,
    deleteCopilotChatTx: (...args: Parameters<typeof actual.deleteCopilotChatTx>) => {
      if (deletion.fail?.(args[1].chatId)) throw new Error('crashed')
      return actual.deleteCopilotChatTx(...args)
    },
  }
})

const DAY_MS = 24 * HOUR_MS
const BUDGET_MS = 60_000

let organizationId: string
let owner: { userId: string; organizationId: string }

async function addChat(
  options: { meetingId?: string; linked?: boolean; deleted?: boolean; userId?: string } = {}
) {
  const { meetingId, linked = meetingId !== undefined, userId = owner.userId } = options
  const [chat] = await db
    .insert(copilotChats)
    .values({
      userId,
      organizationId,
      type: meetingId ? 'meeting' : 'mothership',
      config: meetingId ? { meeting: { id: meetingId } } : null,
      deletedAt: options.deleted ? new Date() : null,
    })
    .returning({ id: copilotChats.id })
  if (meetingId && linked) {
    await db.insert(meetingChat).values({ meetingId, userId, chatId: chat.id })
  }
  return chat.id
}
const setRetention = (dataRetentionSettings: DataRetentionSettings) =>
  db.update(organization).set({ dataRetentionSettings }).where(eq(organization.id, organizationId))

/** Keeps a meeting's lines from being deleted until `work` is done. */
const holdingLines = (meetingId: string, work: () => Promise<void>) =>
  db.transaction(async (tx) => {
    await tx
      .select()
      .from(meetingSegment)
      .where(eq(meetingSegment.meetingId, meetingId))
      .for('update')
    await work()
  })

/** Sweeps while a change to the organization's settings is being saved. */
async function changingWhileSwept(settings: DataRetentionSettings) {
  let sweep: ReturnType<typeof cleanUpMeetings> | undefined
  await db.transaction(async (tx) => {
    await tx
      .update(organization)
      .set({ dataRetentionSettings: settings })
      .where(eq(organization.id, organizationId))
    sweep = runOutsideTransactionContext(() => cleanUpMeetings(BUDGET_MS))
    await sleep(500)
  })
  expect(await sweep).toMatchObject({ failed: 0 })
}

async function survivingChats(ids: string[]) {
  const rows = await db
    .select({ id: copilotChats.id })
    .from(copilotChats)
    .where(inArray(copilotChats.id, ids))
  return rows.map(({ id }) => id)
}
async function backendPurges(chatId: string) {
  const events = await db
    .select({ payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(eq(outboxEvent.eventType, CHAT_BACKEND_CLEANUP_EVENT))
  return events.filter(({ payload }) => JSON.stringify(payload).includes(chatId))
}

beforeEach(async () => {
  deletion.fail = null
  organizationId = await addOrganization()
  owner = { userId: await addMember(organizationId), organizationId }
})
afterEach(async () => {
  vi.useRealTimers()
  await removeFixtures()
})
afterAll(() => {
  vi.unstubAllEnvs()
})

describe('abandoned recordings', () => {
  const live = { status: 'recording' as const }

  it('ends those silent for over ten minutes and no others', async () => {
    const others = await Promise.all([addMember(organizationId), addMember(organizationId)])
    const stale = await addMeeting(owner, { ...live, startedAt: ago(10 * MINUTE_MS + 1_000) })
    const fresh = await addMeeting(
      { organizationId, userId: others[0] },
      { ...live, startedAt: ago(10 * MINUTE_MS - 5_000) }
    )
    const paused = await addMeeting(
      { organizationId, userId: others[1] },
      { status: 'paused', startedAt: ago(HOUR_MS) }
    )
    expect(await endAbandonedRecordings()).toEqual({ ended: 2, failed: 0 })
    expect(await meetingRow(stale)).toMatchObject({ status: 'processing', endedBy: 'watchdog' })
    expect(await meetingRow(paused)).toMatchObject({ status: 'processing', endedBy: 'watchdog' })
    expect((await meetingRow(fresh)).status).toBe('recording')
  })

  it('leaves alone one that comes back while the sweep is waiting for it', async () => {
    const id = await addMeeting(owner, { ...live, startedAt: ago(HOUR_MS) })
    let sweep: ReturnType<typeof endAbandonedRecordings> | undefined
    await db.transaction(async (tx) => {
      await tx.update(meeting).set({ lastHeartbeatAt: new Date() }).where(eq(meeting.id, id))
      sweep = runOutsideTransactionContext(endAbandonedRecordings)
      await sleep(500)
    })
    expect(await sweep).toEqual({ ended: 0, failed: 0 })
    expect((await meetingRow(id)).status).toBe('recording')
  })

  it('ends each once when sweeps overlap', async () => {
    await addMeeting(owner, { ...live, startedAt: ago(HOUR_MS) })
    const results = await Promise.all([endAbandonedRecordings(), endAbandonedRecordings()])
    expect(results.reduce((sum, { ended }) => sum + ended, 0)).toBe(1)
  })
})

describe('transcript retention', () => {
  beforeEach(async () => {
    organizationId = await addOrganization({ meetingTranscriptRetentionHours: 24 })
    owner = { userId: await addMember(organizationId), organizationId }
  })

  it('removes a transcript past its time, keeping the meeting, and no other', async () => {
    const expired = await addMeeting(owner, { startedAt: ago(DAY_MS + 1_000) }, 3)
    const kept = await addMeeting(owner, { startedAt: ago(DAY_MS - 10_000) }, 3)
    const elsewhere = await addOrganization()
    const unlimited = await addMeeting(
      { organizationId: elsewhere, userId: owner.userId },
      { startedAt: ago(400 * DAY_MS) },
      3
    )
    await db.insert(meetingSummary).values({
      meetingId: expired,
      gist: 'Gist',
      body: 'Body',
      model: 'test',
      generatedAt: new Date(),
    })
    for (const meetingId of [expired, kept]) {
      await db
        .insert(meetingPassage)
        .values({ meetingId, passage: 0, search: sql`to_tsvector('simple', 'said')` })
      await db
        .insert(meetingSpeaker)
        .values({ meetingId, label: 'Speaker 1', inferredName: 'Dana', ownerName: 'Dana Kim' })
    }
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ expiredTranscripts: 1, failed: 0 })
    expect(await db.$count(meetingSpeaker, eq(meetingSpeaker.meetingId, expired))).toBe(0)
    expect(await db.$count(meetingSpeaker, eq(meetingSpeaker.meetingId, kept))).toBe(1)
    expect(await lineCount(expired)).toBe(0)
    expect(await db.$count(meetingPassage, eq(meetingPassage.meetingId, expired))).toBe(0)
    expect(await db.$count(meetingPassage, eq(meetingPassage.meetingId, kept))).toBe(1)
    expect((await meetingRow(expired)).transcriptDeletedAt).not.toBeNull()
    expect(await db.$count(meetingSummary, eq(meetingSummary.meetingId, expired))).toBe(1)
    for (const id of [kept, unlimited]) {
      expect(await lineCount(id)).toBe(3)
      expect((await meetingRow(id)).transcriptDeletedAt).toBeNull()
    }
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ expiredTranscripts: 0 })
  })

  it('keeps a transcript to the very moment readers lose it', async () => {
    const now = new Date()
    vi.useFakeTimers({ toFake: ['Date'], now })
    const id = await addMeeting(owner, { startedAt: ago(DAY_MS) }, 1)
    const open = () =>
      readMeetingTranscript.execute({
        principal: as(owner.userId),
        input: { organizationId, meetingId: id },
      })
    await cleanUpMeetings(BUDGET_MS)
    expect((await open()).lines).toHaveLength(1)
    vi.setSystemTime(now.getTime() + 1)
    await expect(open()).rejects.toMatchObject({ code: 'forbidden' })
    await cleanUpMeetings(BUDGET_MS)
    expect(await lineCount(id)).toBe(0)
  })

  it('removes the search passages of a transcript deleted by a version without them', async () => {
    const gone = await addMeeting(owner, { transcriptDeletedAt: new Date() })
    const kept = await addMeeting(owner, {})
    for (const meetingId of [gone, kept])
      await db
        .insert(meetingPassage)
        .values({ meetingId, passage: 0, search: sql`to_tsvector('simple', 'said')` })
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ expiredTranscripts: 0, failed: 0 })
    expect(await db.$count(meetingPassage, eq(meetingPassage.meetingId, gone))).toBe(0)
    expect(await db.$count(meetingPassage, eq(meetingPassage.meetingId, kept))).toBe(1)
  })

  it('removes the speaker names of a transcript deleted by a version without them', async () => {
    const gone = await addMeeting(owner, { transcriptDeletedAt: new Date() })
    const kept = await addMeeting(owner, {})
    for (const meetingId of [gone, kept])
      await db
        .insert(meetingSpeaker)
        .values({ meetingId, label: 'Speaker 1', inferredName: 'Dana' })
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ expiredTranscripts: 0, failed: 0 })
    expect(await db.$count(meetingSpeaker, eq(meetingSpeaker.meetingId, gone))).toBe(0)
    expect(await db.$count(meetingSpeaker, eq(meetingSpeaker.meetingId, kept))).toBe(1)
  })

  it('removes who the meeting app showed speaking with an expired or deleted transcript', async () => {
    const expired = await addMeeting(owner, {
      startedAt: ago(DAY_MS + 1_000),
      status: 'processing',
    })
    const deleted = await addMeeting(owner, {
      transcriptDeletedAt: new Date(),
      status: 'processing',
    })
    const kept = await addMeeting(owner, { status: 'processing' })
    for (const meetingId of [expired, deleted, kept])
      await db
        .insert(meetingSpeakerTurn)
        .values({ meetingId, kind: 'speaking', name: 'Dana', startMs: 0, endMs: 1_000 })
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ expiredTranscripts: 1, failed: 0 })
    for (const gone of [expired, deleted])
      expect(await db.$count(meetingSpeakerTurn, eq(meetingSpeakerTurn.meetingId, gone))).toBe(0)
    expect(await db.$count(meetingSpeakerTurn, eq(meetingSpeakerTurn.meetingId, kept))).toBe(1)
  })

  it('removes who the meeting app showed speaking once the notes are settled, and only then', async () => {
    const written = await addMeeting(owner, { status: 'ready' })
    const failed = await addMeeting(owner, { status: 'failed' })
    const waiting = await addMeeting(owner, { status: 'processing' })
    const recording = await addMeeting(owner, { status: 'recording' })
    for (const meetingId of [written, failed, waiting, recording])
      await db
        .insert(meetingSpeakerTurn)
        .values({ meetingId, kind: 'roster', name: 'Dana', startMs: 0, endMs: 1_000 })
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ failed: 0 })
    for (const gone of [written, failed])
      expect(await db.$count(meetingSpeakerTurn, eq(meetingSpeakerTurn.meetingId, gone))).toBe(0)
    for (const pending of [waiting, recording])
      expect(await db.$count(meetingSpeakerTurn, eq(meetingSpeakerTurn.meetingId, pending))).toBe(1)
  })

  it('takes up a long transcript that an earlier run left part of', async () => {
    const id = await addMeeting(owner, { startedAt: ago(2 * DAY_MS) }, 2_500)
    await cleanUpMeetings(0)
    expect(await lineCount(id)).toBe(2_500)
    await cleanUpMeetings(BUDGET_MS)
    expect(await lineCount(id)).toBe(0)
  })

  it('hides a transcript before deleting any of it, and finishes one left half deleted', async () => {
    const id = await addMeeting(owner, { startedAt: ago(2 * DAY_MS) }, 3)
    let sweep: ReturnType<typeof cleanUpMeetings> | undefined
    await holdingLines(id, async () => {
      sweep = runOutsideTransactionContext(() => cleanUpMeetings(BUDGET_MS))
      await vi.waitFor(async () => {
        const row = await runOutsideTransactionContext(() => meetingRow(id))
        expect(row.transcriptDeletedAt).not.toBeNull()
      })
    })
    await sweep
    expect(await lineCount(id)).toBe(0)

    const interrupted = await addMeeting(
      owner,
      { transcriptDeletedAt: new Date(), transcriptDeleting: true },
      3
    )
    await setRetention({})
    await cleanUpMeetings(BUDGET_MS)
    expect(await lineCount(interrupted)).toBe(0)
    for (const meetingId of [id, interrupted])
      expect((await meetingRow(meetingId)).transcriptDeleting).toBe(false)
  })

  it('keeps a transcript whose retention is lengthened as the sweep reaches it', async () => {
    const id = await addMeeting(owner, { startedAt: ago(2 * DAY_MS) }, 3)
    await changingWhileSwept({ meetingTranscriptRetentionHours: 72 })
    expect(await lineCount(id)).toBe(3)
    expect((await meetingRow(id)).transcriptDeletedAt).toBeNull()
  })

  it('does not let a slow transcript use up the time for purging', async () => {
    const slow = await addMeeting(owner, { startedAt: ago(2 * DAY_MS) }, 1)
    const due = await addMeeting(owner, { deletedAt: ago(31 * DAY_MS) })
    let sweep: ReturnType<typeof cleanUpMeetings> | undefined
    await holdingLines(slow, async () => {
      sweep = runOutsideTransactionContext(() => cleanUpMeetings(400))
      await sleep(800)
    })
    await sweep
    expect(await meetingRow(due)).toBeUndefined()
  })

  it('does not let one organization with a bad setting stop the rest', async () => {
    await addOrganization({ meetingTranscriptRetentionHours: -1 })
    const id = await addMeeting(owner, { startedAt: ago(2 * DAY_MS) }, 1)
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ expiredTranscripts: 1, failed: 1 })
    expect(await lineCount(id)).toBe(0)
  })
})

describe('purging deleted meetings', () => {
  const restore = (meetingId: string) =>
    restoreMeeting.execute({ principal: as(owner.userId), input: { organizationId, meetingId } })

  it('purges after thirty days, or after the organization’s own time, and not before', async () => {
    const due = await addMeeting(owner, { deletedAt: ago(30 * DAY_MS + 1_000) }, 3)
    const recent = await addMeeting(owner, { deletedAt: ago(30 * DAY_MS - 10_000) }, 3)
    const live = await addMeeting(owner, { startedAt: ago(90 * DAY_MS) }, 3)
    const strict = await addOrganization({
      deletedMeetingRetentionHours: 48,
      softDeleteRetentionHours: null,
    })
    const inStrict = (deletedAt: Date) =>
      addMeeting({ organizationId: strict, userId: owner.userId }, { deletedAt })
    const strictDue = await inStrict(ago(2 * DAY_MS + 1_000))
    const strictRecent = await inStrict(ago(2 * DAY_MS - 10_000))

    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 2, failed: 0 })
    for (const id of [due, strictDue]) expect(await meetingRow(id)).toBeUndefined()
    for (const id of [recent, live, strictRecent]) expect(await meetingRow(id)).toBeDefined()
    expect(await lineCount(recent)).toBe(3)
    expect(await lineCount(live)).toBe(3)
  })

  it('never purges where Forever was chosen, and keeps those meetings restorable', async () => {
    await setRetention({ deletedMeetingRetentionHours: null })
    const id = await addMeeting(owner, { deletedAt: ago(400 * DAY_MS) })
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 0, failed: 0 })
    await expect(restore(id)).resolves.toMatchObject({ id })
  })

  it.each([null, 24])(
    'purges what someone recorded thirty days after they leave, not %s',
    async (hours) => {
      await setRetention({ deletedMeetingRetentionHours: hours })
      const left = (ms: number) =>
        addMeeting(owner, { deletedAt: ago(ms), ownerLeftAt: ago(ms) }, 1)
      const due = await left(30 * DAY_MS + 1_000)
      const recent = await left(30 * DAY_MS - 10_000)
      expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 1, failed: 0 })
      expect(await meetingRow(due)).toBeUndefined()
      expect(await lineCount(recent)).toBe(1)
      await expect(restore(recent)).rejects.toMatchObject({ code: 'not_found' })
    }
  )

  it('touches nothing of a meeting whose retention is lengthened as the sweep reaches it', async () => {
    const id = await addMeeting(owner, { deletedAt: ago(31 * DAY_MS) }, 3)
    const chat = await addChat({ meetingId: id })
    await changingWhileSwept({ deletedMeetingRetentionHours: 60 * 24 })
    expect(await lineCount(id)).toBe(3)
    expect(await survivingChats([chat])).toEqual([chat])
    await expect(restore(id)).resolves.toMatchObject({ id, transcriptUnavailable: null })
  })

  it('purges every chat about the meeting, Mothership’s copy included, and no other', async () => {
    const due = await addMeeting(owner, { deletedAt: ago(31 * DAY_MS) })
    const kept = await addMeeting(owner)
    const colleague = await addMember(organizationId)
    const doomed = [
      await addChat({ meetingId: due }),
      await addChat({ meetingId: due, userId: colleague }),
      await addChat({ meetingId: due, linked: false, deleted: true }),
    ]
    const others = [await addChat({ meetingId: kept }), await addChat()]
    await cleanUpMeetings(BUDGET_MS)
    expect(await survivingChats([...doomed, ...others])).toEqual(expect.arrayContaining(others))
    expect(await survivingChats(doomed)).toEqual([])
    for (const id of doomed) expect(await backendPurges(id)).toHaveLength(1)
    for (const id of others) expect(await backendPurges(id)).toEqual([])
  })

  it('finishes what a run that failed partway began', async () => {
    const id = await addMeeting(owner, { deletedAt: ago(31 * DAY_MS) }, 3)
    const other = await addMeeting(owner, { deletedAt: ago(31 * DAY_MS) })
    const chats = [
      await addChat({ meetingId: id }),
      await addChat({ meetingId: id, userId: await addMember(organizationId) }),
    ]
    let deletions = 0
    deletion.fail = () => ++deletions === 2
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 1, failed: 1 })
    expect(await meetingRow(id)).toBeDefined()
    expect(await survivingChats(chats)).toHaveLength(1)
    expect(await meetingRow(other)).toBeUndefined()

    await setRetention({ deletedMeetingRetentionHours: null })
    await expect(restore(id)).rejects.toMatchObject({ code: 'not_found' })
    deletion.fail = null
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 1, failed: 0 })
    expect(await meetingRow(id)).toBeUndefined()
    expect(await survivingChats(chats)).toEqual([])
  })

  it('leaves a meeting in use for the next run, rather than hold up its organization', async () => {
    const id = await addMeeting(owner, { deletedAt: ago(31 * DAY_MS) })
    await db.transaction(async (tx) => {
      await tx.select().from(meeting).where(eq(meeting.id, id)).for('update')
      const swept = await runOutsideTransactionContext(() => cleanUpMeetings(BUDGET_MS))
      expect(swept).toMatchObject({ purgedMeetings: 0, failed: 0 })
      await tx
        .update(organization)
        .set({ name: 'Renamed' })
        .where(eq(organization.id, organizationId))
    })
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 1 })
  })

  it('can be restored to the very moment it is due, and not once its purge may have begun', async () => {
    const now = new Date()
    vi.useFakeTimers({ toFake: ['Date'], now })
    const deletedAt = ago(30 * DAY_MS)
    const [restored, due] = [
      await addMeeting(owner, { deletedAt }),
      await addMeeting(owner, { deletedAt }),
    ]
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 0 })
    await expect(restore(restored)).resolves.toMatchObject({ id: restored })
    vi.setSystemTime(now.getTime() + 1)
    await expect(restore(due)).rejects.toMatchObject({ code: 'not_found' })
    expect(await cleanUpMeetings(BUDGET_MS)).toMatchObject({ purgedMeetings: 1 })
    expect(await meetingRow(restored)).toBeDefined()
  })
})
