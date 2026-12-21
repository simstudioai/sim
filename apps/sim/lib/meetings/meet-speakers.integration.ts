/**
 * Who Google Meet showed speaking, from the browser extension, against real PostgreSQL: kept only
 * for the caller's own meeting while it records, placed in meeting time by wall time whatever the
 * browser's clock says, through pauses, and only up to a meeting's cap.
 */
import { db } from '@sim/db'
import { meetingSpeakerTurn, member } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { asc, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  appendMeetingLines,
  readMeetingTranscript,
  recordMeetSpeakers,
  startMeeting,
} from '@/lib/meetings/application/use-cases'
import { MEETING_MAX_DURATION_MS, MEETING_STALE_AFTER_MS } from '@/lib/meetings/constants'
import {
  addMember,
  addOrganization,
  as,
  backdate,
  meetingRow,
  MINUTE_MS,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'

vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
})
vi.mock('@/lib/meetings/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/meetings/constants')>()),
  MEETING_SPEAKER_TURNS_MAX: 4,
}))

/** How far the stored times may be from exact: the time between sending and Sim reading its clock. */
const SEND_MS = 1_000

let organizationId: string
let owner: string

beforeEach(async () => {
  organizationId = await addOrganization()
  owner = await addMember(organizationId)
})

afterEach(removeFixtures)

afterAll(() => {
  vi.unstubAllEnvs()
})

async function start(userId = owner, organization = organizationId): Promise<string> {
  const { id } = await startMeeting.execute({
    principal: as(userId),
    input: {
      organizationId: organization,
      id: generateId(),
      timeZone: 'America/Los_Angeles',
      deviceId: 'mac-1',
      takeover: false,
    },
  })
  return id
}

/** Dana speaks first and Sam next, four seconds each, as Speaker 1 and Speaker 2. */
async function twoVoices(): Promise<string> {
  const id = await start()
  const line = (seq: number, startMs: number) => ({
    seq,
    capture: 1,
    kind: 'speech' as const,
    track: 'others' as const,
    text: `line ${seq}`,
    startMs,
    endMs: startMs + 4_000,
  })
  await appendMeetingLines.execute({
    principal: as(owner),
    input: {
      organizationId,
      meetingId: id,
      lines: [line(1, 0), line(2, 5_000)],
      speakers: [
        { seq: 1, label: 'Speaker 1' },
        { seq: 2, label: 'Speaker 2' },
      ],
    },
  })
  return id
}

/**
 * What the extension sends from a browser whose clock is `offMs` ahead of Sim's: `turns` as
 * meeting times, with the meeting's start read from Sim.
 */
async function send(
  meetingId: string,
  turns: { name: string; startMs: number; endMs: number }[],
  { userId = owner, offMs = 0 }: { userId?: string; offMs?: number } = {}
) {
  const startedAt = (await meetingRow(meetingId)).startedAt.getTime()
  return recordMeetSpeakers.execute({
    principal: as(userId),
    input: {
      sentAt: Date.now() + offMs,
      turns: turns.map(({ name, startMs, endMs }) => ({
        name,
        startAt: startedAt + offMs + startMs,
        endAt: startedAt + offMs + endMs,
      })),
    },
  })
}

const storedTurns = (meetingId: string) =>
  db
    .select({
      kind: meetingSpeakerTurn.kind,
      name: meetingSpeakerTurn.name,
      startMs: meetingSpeakerTurn.startMs,
      endMs: meetingSpeakerTurn.endMs,
    })
    .from(meetingSpeakerTurn)
    .where(eq(meetingSpeakerTurn.meetingId, meetingId))
    .orderBy(asc(meetingSpeakerTurn.startMs))

const namesOf = async (meetingId: string) =>
  (
    await readMeetingTranscript.execute({
      principal: as(owner),
      input: { organizationId, meetingId },
    })
  ).lines.map((line) => line.speakerName)

function expectNear(actual: number, expected: number) {
  expect(actual).toBeGreaterThanOrEqual(expected - SEND_MS)
  expect(actual).toBeLessThanOrEqual(expected + SEND_MS)
}

describe('naming voices after who Meet showed speaking', () => {
  it('keeps nothing, and says so, once the recording has ended', async () => {
    const id = await start()
    await backdate(id, { status: 'processing', endedBy: 'owner', endedAt: new Date() })
    expect(await send(id, [{ name: 'Dana', startMs: 0, endMs: 4_000 }])).toEqual({
      recording: false,
    })
    expect(await storedTurns(id)).toEqual([])
  })

  it("names the voices, placing turns by Sim's clock however far the browser's is off", async () => {
    const id = await twoVoices()
    const answer = await send(
      id,
      [
        { name: 'Dana', startMs: 0, endMs: 4_000 },
        { name: 'Sam', startMs: 5_000, endMs: 9_000 },
      ],
      { offMs: 90_000 }
    )
    expect(answer).toEqual({ recording: true })
    const [dana, sam] = await storedTurns(id)
    expect(dana).toMatchObject({ kind: 'speaking', name: 'Dana' })
    expectNear(dana.startMs, 0)
    expectNear(dana.endMs, 4_000)
    expect(sam).toMatchObject({ kind: 'speaking', name: 'Sam' })
    expectNear(sam.startMs, 5_000)
    expect(await namesOf(id)).toEqual(['Dana', 'Sam'])
  })

  it('keeps nothing while the recording is paused, and places turns after it by wall time', async () => {
    const id = await start()
    await backdate(id, { startedAt: new Date(Date.now() - 10 * MINUTE_MS), status: 'paused' })
    expect(await send(id, [{ name: 'Dana', startMs: 0, endMs: 4_000 }])).toEqual({
      recording: false,
    })
    expect(await storedTurns(id)).toEqual([])

    await backdate(id, { status: 'recording' })
    const afterPause = 9 * MINUTE_MS
    expect(
      await send(id, [{ name: 'Dana', startMs: afterPause, endMs: afterPause + 4_000 }])
    ).toEqual({ recording: true })
    const [turn] = await storedTurns(id)
    expectNear(turn.startMs, afterPause)
  })

  it('keeps nothing for a recording its Mac went quiet on, or one past the longest a meeting may be', async () => {
    const quiet = await start()
    await backdate(quiet, {
      lastHeartbeatAt: new Date(Date.now() - MEETING_STALE_AFTER_MS - MINUTE_MS),
    })
    expect(await send(quiet, [{ name: 'Dana', startMs: 0, endMs: 4_000 }])).toEqual({
      recording: false,
    })
    expect(await storedTurns(quiet)).toEqual([])

    await backdate(quiet, { status: 'processing', endedBy: 'watchdog', endedAt: new Date() })
    const spent = await start()
    await backdate(spent, { startedAt: new Date(Date.now() - MEETING_MAX_DURATION_MS - MINUTE_MS) })
    expect(await send(spent, [{ name: 'Dana', startMs: 0, endMs: 4_000 }])).toEqual({
      recording: false,
    })
    expect(await storedTurns(spent)).toEqual([])
  })

  it('drops what Meet showed before the recording started, and keeps the rest of a turn across it', async () => {
    const id = await start()
    await backdate(id, { startedAt: new Date(Date.now() - MINUTE_MS) })
    await send(id, [
      { name: 'Dana', startMs: -20_000, endMs: -10_000 },
      { name: 'Sam', startMs: -5_000, endMs: 5_000 },
    ])
    const turns = await storedTurns(id)
    expect(turns.map(({ name }) => name)).toEqual(['Sam'])
    expect(turns[0].startMs).toBe(0)
    expectNear(turns[0].endMs, 5_000)
  })

  it("never touches another person's recording", async () => {
    const id = await twoVoices()
    const colleague = await addMember(organizationId)
    expect(
      await send(id, [{ name: 'Dana', startMs: 0, endMs: 4_000 }], { userId: colleague })
    ).toEqual({ recording: false })
    expect(await storedTurns(id)).toEqual([])
  })

  it('finds the recording in whichever of their organizations it is', async () => {
    const other = await addOrganization()
    await db
      .insert(member)
      .values({ id: generateId(), organizationId: other, userId: owner, role: 'member' })
    const id = await start(owner, other)
    expect(await send(id, [{ name: 'Dana', startMs: 0, endMs: 4_000 }])).toEqual({
      recording: true,
    })
    expect((await storedTurns(id)).map(({ name }) => name)).toEqual(['Dana'])
  })

  it('keeps no more turns than a meeting holds', async () => {
    const id = await start()
    await send(
      id,
      Array.from({ length: 6 }, (_, i) => ({
        name: 'Dana',
        startMs: i * 1_000,
        endMs: i * 1_000 + 500,
      }))
    )
    expect(await storedTurns(id)).toHaveLength(4)
  })
})
