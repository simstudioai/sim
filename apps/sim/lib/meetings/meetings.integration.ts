/**
 * Recording and reading meetings against real PostgreSQL: one recording per person however
 * requests race, retried and stale recorder messages, late uploads, and who can read what as
 * shares, organization policy, retention and deletion change.
 */
import type { AdminPrincipal } from '@sim/auth/principal'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  auditLog,
  meeting,
  meetingSegment,
  meetingShare,
  member,
  organization,
} from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateAdminOrganizationDataRetention } from '@/lib/admin/organizations/settings'
import {
  removeUserFromOrganization,
  transferUserBetweenOrganizations,
} from '@/lib/billing/organizations/membership'
import {
  appendMeetingLines,
  deleteMeeting,
  getMeeting,
  listMeetings,
  nameMeetingSpeaker,
  readMeetingTranscript,
  recordMeetingHeartbeat,
  renameMeeting,
  restoreMeeting,
  resumeMeeting,
  startMeeting,
  stopMeeting,
} from '@/lib/meetings/application/use-cases'
import { MEETING_LIST_PAGE_SIZE, MEETING_TRANSCRIPT_PAGE_SIZE } from '@/lib/meetings/constants'
import {
  addMember,
  addOrganization,
  ago,
  as,
  backdate,
  HOUR_MS,
  meetingRow,
  MINUTE_MS,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import { removeMemberMeetings } from '@/lib/meetings/membership'
import { type LineSpeaker, startRecording, type TranscriptLine } from '@/lib/meetings/recording'
import { restoreMeeting as restoreStoredMeeting } from '@/lib/meetings/repository'
import { updateOrganizationDataRetention } from '@/lib/organizations/application/configuration'

vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
})
/** Stopping starts a summary, which has a suite of its own. */
vi.mock('@/lib/meetings/summary/start', () => ({ startSummary: vi.fn() }))

const MAC = 'mac-1'
const OTHER_MAC = 'mac-2'

let organizationId: string
let owner: string
let colleague: string
function start(
  options: { id?: string; userId?: string; deviceId?: string; takeover?: boolean } = {}
) {
  return startMeeting.execute({
    principal: as(options.userId ?? owner),
    input: {
      organizationId,
      id: options.id ?? generateId(),
      timeZone: 'America/Los_Angeles',
      deviceId: options.deviceId ?? MAC,
      takeover: options.takeover ?? false,
    },
  })
}

const line = (
  seq: number,
  overrides: { capture?: number; startMs?: number } = {}
): TranscriptLine => ({
  seq,
  capture: overrides.capture ?? 1,
  kind: 'speech',
  track: 'me',
  text: `line ${seq}`,
  startMs: overrides.startMs ?? seq * 1_000,
  endMs: (overrides.startMs ?? seq * 1_000) + 500,
})

const append = (meetingId: string, lines: TranscriptLine[], userId = owner) =>
  appendMeetingLines.execute({ principal: as(userId), input: { organizationId, meetingId, lines } })
const beat = (meetingId: string, capture = 1, status: 'recording' | 'paused' = 'recording') =>
  recordMeetingHeartbeat.execute({
    principal: as(owner),
    input: { organizationId, meetingId, capture, status },
  })
const stop = (meetingId: string, capture = 1, userId = owner) =>
  stopMeeting.execute({ principal: as(userId), input: { organizationId, meetingId, capture } })
const resume = (meetingId: string, capture = 2, deviceId = MAC) =>
  resumeMeeting.execute({
    principal: as(owner),
    input: { organizationId, meetingId, capture, deviceId },
  })
const read = (meetingId: string, userId = owner) =>
  getMeeting.execute({ principal: as(userId), input: { organizationId, meetingId } })
const transcript = (meetingId: string, userId = owner, afterSeq?: number) =>
  readMeetingTranscript.execute({
    principal: as(userId),
    input: { organizationId, meetingId, afterSeq },
  })
const remove = (meetingId: string, userId = owner) =>
  deleteMeeting.execute({ principal: as(userId), input: { organizationId, meetingId } })
const rename = (meetingId: string, userId = owner) =>
  renameMeeting.execute({
    principal: as(userId),
    input: { organizationId, meetingId, title: 'Renamed' },
  })
const keepTranscriptsFor = (hours: number) =>
  db
    .update(organization)
    .set({ dataRetentionSettings: { meetingTranscriptRetentionHours: hours } })
    .where(eq(organization.id, organizationId))
const list = (view: 'mine' | 'shared' | 'deleted', userId = owner) =>
  listMeetings.execute({ principal: as(userId), input: { organizationId, view } })
const share = (meetingId: string, userId = colleague) =>
  db.insert(meetingShare).values({ meetingId, userId })

async function seqs(meetingId: string): Promise<number[]> {
  const rows = await db
    .select({ seq: meetingSegment.seq })
    .from(meetingSegment)
    .where(eq(meetingSegment.meetingId, meetingId))
  return rows.map((row) => row.seq).sort((a, b) => a - b)
}

async function finished(): Promise<string> {
  const { id } = await start()
  await append(id, [line(1), line(2)])
  await stop(id)
  return id
}

/** A recording whose Mac went silent, closed when its owner started another. */
async function abandoned(): Promise<string> {
  const { id } = await start()
  await append(id, [line(1)])
  await backdate(id, { lastHeartbeatAt: ago(11 * MINUTE_MS) })
  const next = await start()
  await stop(next.id)
  return id
}

beforeEach(async () => {
  organizationId = await addOrganization()
  owner = await addMember(organizationId)
  colleague = await addMember(organizationId)
})

afterEach(removeFixtures)

afterAll(() => {
  vi.unstubAllEnvs()
})

describe('one recording per person', () => {
  it('refuses a second start, naming the recording in the way', async () => {
    const first = await start()
    await expect(start({ deviceId: OTHER_MAC })).rejects.toMatchObject({
      reason: 'recording_elsewhere',
      activeMeeting: { id: first.id, onThisDevice: false },
    })
  })

  it('lets exactly one of several simultaneous starts win', async () => {
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => start()))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    for (const result of results) {
      if (result.status === 'rejected')
        expect(result.reason).toMatchObject({ reason: 'recording_elsewhere' })
    }
  })

  it('returns the same meeting when a start whose reply was lost is sent again', async () => {
    const id = generateId()
    await start({ id })
    expect((await start({ id })).id).toBe(id)
    expect((await list('mine')).data).toHaveLength(1)
  })

  it('makes one meeting of the same start sent twice at once', async () => {
    const id = generateId()
    const started = await Promise.all([start({ id }), start({ id }), start({ id })])
    expect(started.map((recording) => recording.id)).toEqual([id, id, id])
  })

  it('counts a paused meeting as a recording', async () => {
    const { id } = await start()
    await beat(id, 1, 'paused')
    await expect(start()).rejects.toMatchObject({ reason: 'recording_elsewhere' })
    await expect(append(id, [line(1)])).resolves.toEqual({ accepted: [1], reused: [] })
  })

  it('never hands over a meeting whose id someone else sends', async () => {
    const { id } = await start()
    await expect(start({ id, userId: colleague })).rejects.toMatchObject({
      name: 'MeetingNotFoundError',
    })
  })

  it('replaces an abandoned recording without asking', async () => {
    const { id } = await start()
    await backdate(id, { lastHeartbeatAt: ago(11 * MINUTE_MS) })
    await start()
    expect((await meetingRow(id)).endedBy).toBe('watchdog')
  })

  it('moves recording to another Mac, keeping only what the first heard before the move', async () => {
    const first = await start()
    await start({ deviceId: OTHER_MAC, takeover: true })
    await expect(
      append(first.id, [line(1, { startMs: 0 }), line(2, { startMs: HOUR_MS })])
    ).resolves.toEqual({ accepted: [1], reused: [] })
    await expect(append(first.id, [line(3, { startMs: HOUR_MS })])).rejects.toMatchObject({
      reason: 'stopped_elsewhere',
    })
    await expect(beat(first.id)).rejects.toMatchObject({ reason: 'stopped_elsewhere' })
  })
})

describe('uploads', () => {
  it('stores a resent line once and still acknowledges it', async () => {
    const { id } = await start()
    await append(id, [line(1), line(2)])
    await expect(append(id, [line(2), line(3)])).resolves.toEqual({ accepted: [2, 3], reused: [] })
    expect(await seqs(id)).toEqual([1, 2, 3])
  })

  it('does not acknowledge a line whose number already holds another', async () => {
    const { id } = await start()
    await append(id, [line(1)])
    for (const change of [
      { text: 'something else' },
      { endMs: 9_000 },
      { track: 'others' as const },
    ]) {
      const different = { ...line(1), ...change }
      await expect(append(id, [different, line(2)])).resolves.toEqual({
        accepted: [2],
        reused: [1],
      })
    }
  })

  it('names the speakers of stored lines from the call, changing nothing else', async () => {
    const others = { ...line(1), track: 'others' as const }
    const other = await start()
    await append(other.id, [others])
    await stop(other.id)
    const { id } = await start()
    await append(id, [others, line(2)])
    const before = await transcript(id)
    const label = (speakers: LineSpeaker[], lines: TranscriptLine[] = []) =>
      appendMeetingLines.execute({
        principal: as(owner),
        input: { organizationId, meetingId: id, lines, speakers },
      })
    const named = [
      { seq: 1, label: 'Speaker 1' },
      { seq: 2, label: 'Speaker 2' },
      { seq: 99, label: 'Speaker 3' },
    ]
    const nothing = { accepted: [], reused: [] }
    await expect(label(named)).resolves.toEqual(nothing)
    await expect(label(named)).resolves.toEqual(nothing)
    expect((await transcript(id)).lines).toEqual([
      { ...before.lines[0], speakerLabel: 'Speaker 1' },
      before.lines[1],
    ])

    await label(
      [
        { seq: 1, label: 'Speaker 4' },
        { seq: 3, label: 'Speaker 4' },
      ],
      [{ ...others, seq: 3 }]
    )
    await expect(append(id, [others])).resolves.toEqual({ accepted: [1], reused: [] })
    expect((await transcript(other.id)).lines[0].speakerLabel).toBeNull()
    expect((await transcript(id)).lines.map((row) => row.speakerLabel)).toEqual([
      'Speaker 4',
      null,
      'Speaker 4',
    ])
  })

  it('names speakers for just as long as it takes lines', async () => {
    const name = (meetingId: string, userId = owner) =>
      appendMeetingLines.execute({
        principal: as(userId),
        input: {
          organizationId,
          meetingId,
          lines: [],
          speakers: [{ seq: 1, label: 'Speaker 1' }],
        },
      })
    await expect(name(await finished())).rejects.toMatchObject({ reason: 'stopped' })
    const closed = await abandoned()
    await expect(name(closed)).resolves.toEqual({ accepted: [], reused: [] })
    await expect(name(closed, colleague)).rejects.toMatchObject({ code: 'not_found' })
    await remove(closed)
    await expect(name(closed)).rejects.toMatchObject({ name: 'MeetingGoneError' })
  })

  it('takes no lines after the owner stops', async () => {
    const id = await finished()
    await expect(append(id, [line(3)])).rejects.toMatchObject({ reason: 'stopped' })
    expect(await seqs(id)).toEqual([1, 2])
  })

  it('takes late lines into a meeting closed while its Mac was offline', async () => {
    const id = await abandoned()
    await expect(append(id, [line(2)])).resolves.toEqual({ accepted: [2], reused: [] })
    expect(await seqs(id)).toEqual([1, 2])
  })

  it('refuses lines for a capture that has not started', async () => {
    const { id } = await start()
    await expect(append(id, [line(1, { capture: 2 })])).rejects.toMatchObject({
      reason: 'stopped',
    })
  })

  it('tells the recorder to discard lines of a deleted or expired meeting', async () => {
    const deleted = await abandoned()
    await deleteMeeting.execute({
      principal: as(owner),
      input: { organizationId, meetingId: deleted },
    })
    await expect(append(deleted, [line(2)])).rejects.toMatchObject({ name: 'MeetingGoneError' })

    const expired = await abandoned()
    await backdate(expired, { startedAt: ago(25 * HOUR_MS) })
    await keepTranscriptsFor(24)
    await expect(append(expired, [line(2)])).rejects.toMatchObject({ name: 'MeetingGoneError' })
  })
})

describe('speaker names', () => {
  const heard = (seq: number, label: string): [TranscriptLine, LineSpeaker] => [
    { ...line(seq), track: 'others' },
    { seq, label },
  ]
  async function recorded() {
    const { id } = await start()
    const [first, firstLabel] = heard(1, 'Speaker 1')
    const [second, secondLabel] = heard(2, 'Speaker 2')
    await appendMeetingLines.execute({
      principal: as(owner),
      input: {
        organizationId,
        meetingId: id,
        lines: [first, second],
        speakers: [firstLabel, secondLabel],
      },
    })
    return id
  }
  const infer = (meetingId: string, speakerNames: { label: string; name: string }[]) =>
    appendMeetingLines.execute({
      principal: as(owner),
      input: { organizationId, meetingId, lines: [], speakerNames },
    })
  const give = (meetingId: string, label: string, name: string | null, userId = owner) =>
    nameMeetingSpeaker.execute({
      principal: as(userId),
      input: { organizationId, meetingId, label, name },
    })
  const namesOf = async (meetingId: string, userId = owner) =>
    (await transcript(meetingId, userId)).lines.map((row) => row.speakerName)

  it('keeps the last inferred name, and the owner’s over it until they take theirs back', async () => {
    const id = await recorded()
    await infer(id, [{ label: 'Speaker 1', name: 'Dana' }])
    await infer(id, [{ label: 'Speaker 1', name: 'Dana Kim' }])
    expect(await namesOf(id)).toEqual(['Dana Kim', null])

    await give(id, 'Speaker 1', 'Dana K.')
    await infer(id, [{ label: 'Speaker 1', name: 'Diana' }])
    expect((await read(id)).speakers).toEqual([
      { label: 'Speaker 1', name: 'Dana K.', source: 'owner' },
    ])

    await give(id, 'Speaker 1', null)
    expect(await namesOf(id)).toEqual(['Diana', null])
    await give(id, 'Speaker 2', 'Sam')
    await give(id, 'Speaker 2', null)
    expect((await read(id)).speakers).toEqual([
      { label: 'Speaker 1', name: 'Diana', source: 'inferred' },
    ])
  })

  it('never names a voice after the owner, nor two voices alike', async () => {
    const id = await recorded()
    await infer(id, [
      { label: 'Speaker 1', name: 'Dana' },
      { label: 'Speaker 2', name: 'Sam' },
    ])
    await infer(id, [{ label: 'Speaker 1', name: 'PERSON' }])
    expect(await namesOf(id)).toEqual([null, 'Sam'])
    // A label no line holds any more, as when the recorder merged two, takes no name from another.
    await infer(id, [{ label: 'Speaker 9', name: 'Sam' }])
    expect(await namesOf(id)).toEqual([null, 'Sam'])

    await infer(id, [{ label: 'Speaker 1', name: 'Sam (2)' }])
    expect(await namesOf(id)).toEqual([null, null])
    expect((await read(id)).speakers).toEqual([
      { label: 'Speaker 9', name: 'Sam', source: 'inferred' },
    ])

    // A name taken from one voice in the same breath it goes to another is that voice's alone.
    await infer(id, [{ label: 'Speaker 1', name: 'Kim' }])
    await infer(id, [
      { label: 'Speaker 1', name: 'person' },
      { label: 'Speaker 2', name: 'Kim' },
    ])
    expect(await namesOf(id)).toEqual([null, 'Kim'])
  })

  it('lets only the owner name a voice the transcript holds', async () => {
    const id = await recorded()
    await share(id)
    await expect(give(id, 'Speaker 1', 'Dana', colleague)).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(give(id, 'Speaker 9', 'Dana')).rejects.toMatchObject({ code: 'validation' })
    expect((await read(id)).speakers).toEqual([])
  })

  it('shows names to whoever can read the transcript, and to no one else', async () => {
    const id = await recorded()
    await give(id, 'Speaker 2', 'Sam')
    await stop(id)
    await share(id)
    expect(await namesOf(id, colleague)).toEqual([null, 'Sam'])
    await db
      .update(organization)
      .set({ meetingSettings: { transcriptSharing: false } })
      .where(eq(organization.id, organizationId))
    expect((await read(id, colleague)).speakers).toEqual([])
    expect((await read(id)).speakers).toHaveLength(1)
  })
})

describe('heartbeat', () => {
  it('reopens a meeting closed while its Mac was offline', async () => {
    const id = await abandoned()
    await beat(id)
    expect(await meetingRow(id)).toMatchObject({
      status: 'recording',
      endedAt: null,
      endedBy: null,
    })
  })

  it('does not reopen one while the owner is recording another', async () => {
    const id = await abandoned()
    const other = await start()
    await expect(beat(id)).rejects.toMatchObject({ reason: 'stopped' })
    expect((await read(other.id)).status).toBe('recording')
  })

  it('does not reopen one its owner has since shared', async () => {
    const id = await abandoned()
    await share(id)
    await expect(beat(id)).rejects.toMatchObject({ reason: 'stopped' })
    expect((await meetingRow(id)).status).toBe('processing')
  })

  it('ends a recording that reaches three hours, still taking the lines it holds', async () => {
    const { id } = await start()
    await backdate(id, { startedAt: ago(3 * HOUR_MS + MINUTE_MS) })
    await expect(beat(id)).rejects.toMatchObject({ reason: 'stopped' })
    expect((await meetingRow(id)).status).toBe('processing')
    await expect(append(id, [line(1)])).resolves.toEqual({ accepted: [1], reused: [] })
  })

  it('never reopens a meeting its owner stopped, or one past three hours', async () => {
    await expect(beat(await finished())).rejects.toMatchObject({ reason: 'stopped' })

    const long = await abandoned()
    await backdate(long, { startedAt: ago(3 * HOUR_MS + MINUTE_MS) })
    await expect(beat(long)).rejects.toMatchObject({ reason: 'stopped' })
  })
})

describe('resume', () => {
  it('ignores a Stop left over from before the resume', async () => {
    const id = await finished()
    await resume(id)
    expect(await resume(id)).toMatchObject({ id, capture: 2 })
    await stop(id, 1)
    expect((await read(id)).status).toBe('recording')
    await expect(beat(id, 1)).rejects.toMatchObject({ reason: 'superseded' })
    await stop(id, 2)
    expect((await read(id)).status).toBe('processing')
  })

  it('still takes lines its Mac was holding from before the resume', async () => {
    const id = await abandoned()
    await resume(id)
    await expect(append(id, [line(2), line(3, { capture: 2 })])).resolves.toEqual({
      accepted: [2, 3],
      reused: [],
    })
  })

  it('is refused on another Mac, after half an hour, and once shared', async () => {
    const id = await finished()
    await expect(resume(id, 2, OTHER_MAC)).rejects.toMatchObject({ reason: 'not_resumable' })

    await backdate(id, { startedAt: ago(HOUR_MS), endedAt: ago(31 * MINUTE_MS) })
    await expect(resume(id)).rejects.toMatchObject({ reason: 'not_resumable' })

    await backdate(id, { endedAt: ago(MINUTE_MS) })
    await share(id)
    await expect(resume(id)).rejects.toMatchObject({ reason: 'not_resumable' })
  })

  it('dates an abandoned meeting by its last sign of life, however late its Stop arrives', async () => {
    const { id } = await start()
    const lastHeartbeatAt = ago(40 * MINUTE_MS)
    await backdate(id, { startedAt: ago(HOUR_MS), lastHeartbeatAt })
    await append(id, [line(1)])
    await stop((await start()).id)
    await stop(id)
    expect((await meetingRow(id)).endedAt).toEqual(lastHeartbeatAt)
    await expect(resume(id)).rejects.toMatchObject({ reason: 'not_resumable' })
  })

  it('is refused while the owner records another meeting', async () => {
    const id = await finished()
    await start()
    await expect(resume(id)).rejects.toMatchObject({ reason: 'recording_elsewhere' })
  })
})

describe('leaving while a meeting comes back', () => {
  /** Runs `attempt` while its owner's membership is being ended, then lets that commit. */
  async function whileLeaving(attempt: () => Promise<unknown>) {
    let outcome: Promise<unknown> | undefined
    await db.transaction(async (tx) => {
      await tx.delete(member).where(eq(member.userId, owner))
      outcome = runOutsideTransactionContext(attempt).catch((error: unknown) => error)
      await sleep(500)
      await removeMemberMeetings(tx, { organizationId, userId: owner })
    })
    return outcome
  }

  it('neither resumes nor reopens it', async () => {
    const stopped = await finished()
    expect(await whileLeaving(() => resume(stopped))).toMatchObject({ code: 'not_found' })
    expect(await meetingRow(stopped)).toMatchObject({ status: 'processing', capture: 1 })

    owner = await addMember(organizationId)
    const closed = await abandoned()
    expect(await whileLeaving(() => beat(closed))).toMatchObject({ code: 'not_found' })
    expect(await meetingRow(closed)).toMatchObject({ status: 'processing', endedBy: 'watchdog' })
  })
})

describe('who can read', () => {
  it('keeps a meeting from everyone but its owner', async () => {
    const id = await finished()
    const asColleague = { principal: as(colleague), input: { organizationId, meetingId: id } }
    for (const attempt of [
      () => read(id, colleague),
      () => transcript(id, colleague),
      () => append(id, [line(9)], colleague),
      () => stop(id, 1, colleague),
      () => deleteMeeting.execute(asColleague),
      () =>
        renameMeeting.execute({
          ...asColleague,
          input: { ...asColleague.input, title: 'Mine now' },
        }),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'not_found' })
    }
    expect((await list('shared', colleague)).data).toEqual([])
  })

  it('opens a shared meeting to the person it is shared with, without letting them change it', async () => {
    const id = await finished()
    await share(id)
    expect(await read(id, colleague)).toMatchObject({ id, isOwner: false })
    expect((await transcript(id, colleague)).lines).toHaveLength(2)
    expect((await list('shared', colleague)).data.map((row) => row.id)).toEqual([id])
    expect((await list('mine', colleague)).data).toEqual([])
    for (const attempt of [() => rename(id, colleague), () => append(id, [line(9)], colleague)]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'not_found' })
    }
    await expect(
      deleteMeeting.execute({
        principal: as(colleague),
        input: { organizationId, meetingId: id },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('hides shared transcripts, not the owner’s, while the organization does not share them', async () => {
    const id = await finished()
    await share(id)
    await db
      .update(organization)
      .set({ meetingSettings: { transcriptSharing: false } })
      .where(eq(organization.id, organizationId))
    expect((await read(id, colleague)).transcriptUnavailable).toBe('sharing_off')
    await expect(transcript(id, colleague)).rejects.toMatchObject({ code: 'forbidden' })
    expect((await transcript(id)).lines).toHaveLength(2)
  })

  it('hides an expired transcript from everyone at once, keeping the meeting', async () => {
    const id = await finished()
    await share(id)
    await backdate(id, { startedAt: ago(25 * HOUR_MS) })
    await keepTranscriptsFor(24)
    expect((await read(id)).transcriptUnavailable).toBe('retention')
    await expect(transcript(id)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(transcript(id, colleague)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('keeps transcripts expired when an admin saves an unrelated retention setting', async () => {
    const id = await finished()
    await backdate(id, { startedAt: ago(25 * HOUR_MS) })
    await keepTranscriptsFor(24)
    await db.update(member).set({ role: 'owner' }).where(eq(member.userId, owner))
    await updateOrganizationDataRetention.execute({
      principal: as(owner),
      input: { organizationId, settings: { logRetentionHours: 720 } },
    })
    await expect(transcript(id)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('saves two admins’ different retention settings at once, and only what each changed', async () => {
    await db.update(member).set({ role: 'owner' }).where(eq(member.userId, owner))
    await keepTranscriptsFor(24)
    const admin: AdminPrincipal = {
      kind: 'admin',
      access: 'write',
      credential: { kind: 'environment', humanEmail: 'operator@sim.test' },
    }
    let saves: Promise<unknown> | undefined
    await db.transaction(async (tx) => {
      await tx
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .for('update')
      saves = runOutsideTransactionContext(() =>
        Promise.all([
          updateOrganizationDataRetention.execute({
            principal: as(owner),
            input: { organizationId, settings: { logRetentionHours: 720 } },
          }),
          updateAdminOrganizationDataRetention.execute({
            principal: admin,
            input: { organizationId, settings: { taskCleanupHours: 240 } },
          }),
        ])
      )
      await sleep(500)
    })
    await saves
    const [saved] = await db
      .select({ settings: organization.dataRetentionSettings })
      .from(organization)
      .where(eq(organization.id, organizationId))
    expect(saved.settings).toEqual({
      meetingTranscriptRetentionHours: 24,
      logRetentionHours: 720,
      taskCleanupHours: 240,
    })
  })

  it('refuses rather than widens access when the organization setting is malformed', async () => {
    const id = await finished()
    await share(id)
    await db
      .update(organization)
      .set({ meetingSettings: JSON.parse('{"transcriptSharing":"no"}') })
      .where(eq(organization.id, organizationId))
    await expect(transcript(id, colleague)).rejects.toMatchObject({ name: 'ZodError' })
    await expect(stop(id)).resolves.toMatchObject({ id })
  })

  it('never reaches a meeting from another organization its owner has moved to', async () => {
    const id = await finished()
    const elsewhere = await addOrganization()
    await db.update(member).set({ organizationId: elsewhere }).where(eq(member.userId, owner))
    organizationId = elsewhere
    for (const attempt of [
      () => read(id),
      () => transcript(id),
      () => append(id, [line(9)]),
      () => rename(id),
      () => remove(id),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'not_found' })
    }
  })

  it('reads a long transcript page by page without losing a line', async () => {
    const { id } = await start()
    const total = MEETING_TRANSCRIPT_PAGE_SIZE + 1
    await db
      .insert(meetingSegment)
      .values(Array.from({ length: total }, (_, seq) => ({ meetingId: id, ...line(seq) })))
    const first = await transcript(id)
    const second = await transcript(id, owner, first.nextAfterSeq ?? undefined)
    expect(second.nextAfterSeq).toBeNull()
    expect([...first.lines, ...second.lines].map((entry) => entry.seq)).toEqual(
      Array.from({ length: total }, (_, seq) => seq)
    )
  })
})

describe('deleting', () => {
  it('refuses while recording, then hides the meeting from everyone', async () => {
    const { id } = await start()
    const target = { principal: as(owner), input: { organizationId, meetingId: id } }
    await expect(deleteMeeting.execute(target)).rejects.toMatchObject({ code: 'conflict' })
    await stop(id)
    await share(id)
    await deleteMeeting.execute(target)
    await expect(read(id)).rejects.toMatchObject({ code: 'not_found' })
    await expect(read(id, colleague)).rejects.toMatchObject({ code: 'not_found' })
    expect((await list('deleted')).data.map((row) => row.id)).toEqual([id])
  })

  it('lists as deleted only what can still be restored', async () => {
    const [kept, expired] = [await finished(), await finished()]
    await remove(kept)
    await remove(expired)
    await backdate(expired, { deletedAt: ago(31 * 24 * HOUR_MS) })
    expect((await list('deleted')).data.map((row) => row.id)).toEqual([kept])
    await expect(
      restoreMeeting.execute({
        principal: as(owner),
        input: { organizationId, meetingId: expired },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('comes back with everyone it was shared with', async () => {
    const id = await finished()
    await share(id)
    await remove(id)
    await restoreMeeting.execute({ principal: as(owner), input: { organizationId, meetingId: id } })
    expect(await read(id, colleague)).toMatchObject({ id })
  })

  it('audits who deleted and restored it, without its title, and nothing for a refusal', async () => {
    const id = await finished()
    const { title } = await meetingRow(id)
    const target = { principal: as(owner), input: { organizationId, meetingId: id } }
    await expect(
      deleteMeeting.execute({ ...target, principal: as(colleague) })
    ).rejects.toMatchObject({ code: 'not_found' })
    await deleteMeeting.execute(target)
    await restoreMeeting.execute(target)
    const rows = await vi.waitFor(async () => {
      const entries = await db.select().from(auditLog).where(eq(auditLog.resourceId, id))
      expect(entries).toHaveLength(2)
      return entries
    })
    expect(rows.map((row) => row.action).sort()).toEqual(['meeting.deleted', 'meeting.restored'])
    for (const row of rows)
      expect(row).toMatchObject({
        actorId: owner,
        resourceType: 'meeting',
        metadata: { organizationId },
      })
    expect(JSON.stringify(rows)).not.toContain(title)
  })
})

it('moving to another organization deletes a person’s meetings there and ends what was shared with them, for good', async () => {
  const theirs = await finished()
  await share(theirs)
  const { id: given } = await start({ userId: colleague })
  await stop(given, 1, colleague)
  await share(given, owner)
  const elsewhere = await addOrganization()
  const move = (from: string, to: string) =>
    transferUserBetweenOrganizations({
      userId: owner,
      sourceOrganizationId: from,
      destinationOrganizationId: to,
      role: 'member',
    })
  expect(await move(organizationId, elsewhere)).toMatchObject({ success: true })
  expect(await meetingRow(theirs)).toMatchObject({
    deletedAt: expect.any(Date),
    ownerLeftAt: expect.any(Date),
  })
  expect(await db.select().from(meetingShare).where(eq(meetingShare.userId, owner))).toEqual([])

  expect(await move(elsewhere, organizationId)).toMatchObject({ success: true })
  for (const [meetingId, userId] of [
    [theirs, owner],
    [theirs, colleague],
    [given, owner],
  ])
    await expect(read(meetingId, userId)).rejects.toMatchObject({ code: 'not_found' })
  expect(await read(given, colleague)).toMatchObject({ id: given })
  await expect(
    restoreMeeting.execute({ principal: as(owner), input: { organizationId, meetingId: theirs } })
  ).rejects.toMatchObject({ code: 'not_found' })
  for (const view of ['mine', 'shared', 'deleted'] as const)
    expect((await list(view)).data).toEqual([])
})

it('leaving the organization deletes a person’s meetings and ends their shares for good', async () => {
  const shared = await finished()
  await share(shared)
  const theirs = await start({ userId: colleague })
  const [membership] = await db.select().from(member).where(eq(member.userId, colleague))
  const result = await removeUserFromOrganization({
    userId: colleague,
    organizationId,
    memberId: membership.id,
    skipBillingLogic: true,
  })
  expect(result).toMatchObject({ success: true })
  await expect(
    startRecording(
      { userId: colleague, organizationId },
      { id: generateId(), title: 'Late', timeZone: 'UTC', deviceId: MAC, takeover: false }
    )
  ).rejects.toMatchObject({ code: 'not_found' })
  await expect(
    restoreStoredMeeting({ userId: colleague, organizationId }, theirs.id, async () => {})
  ).rejects.toMatchObject({ code: 'not_found' })
  await db.insert(member).values(membership)
  await expect(read(shared, colleague)).rejects.toMatchObject({ code: 'not_found' })
  await expect(read(theirs.id, colleague)).rejects.toMatchObject({ code: 'not_found' })
  expect(await read(shared)).toMatchObject({ id: shared })

  await expect(
    restoreMeeting.execute({
      principal: as(colleague),
      input: { organizationId, meetingId: theirs.id },
    })
  ).rejects.toMatchObject({ code: 'not_found' })
  expect((await list('deleted', colleague)).data).toEqual([])
  expect(await meetingRow(theirs.id)).toMatchObject({
    status: 'processing',
    endedBy: 'access_lost',
  })
})

it('pages through meetings that started at the same moment without skipping or repeating', async () => {
  const total = MEETING_LIST_PAGE_SIZE + 5
  const startedAt = ago(HOUR_MS)
  await db.insert(meeting).values(
    Array.from({ length: total }, () => ({
      id: generateId(),
      ownerUserId: owner,
      organizationId,
      title: 'Standup',
      timeZone: 'UTC',
      recorderDeviceId: MAC,
      sttModel: 'test',
      status: 'ready' as const,
      startedAt,
      lastHeartbeatAt: startedAt,
    }))
  )
  const first = await list('mine')
  const second = await listMeetings.execute({
    principal: as(owner),
    input: { organizationId, view: 'mine', cursorKeys: first.nextCursorKeys ?? undefined },
  })
  expect(second.nextCursorKeys).toBeNull()
  const ids = [...first.data, ...second.data].map((entry) => entry.id)
  expect(ids).toHaveLength(total)
  expect(new Set(ids).size).toBe(total)
})
