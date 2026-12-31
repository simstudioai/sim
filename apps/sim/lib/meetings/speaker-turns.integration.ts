/**
 * Naming voices after who Zoom, Meet or Teams showed speaking, against real PostgreSQL: turns kept
 * once however often they are sent and only up to a meeting's cap, the owner's name over the app's
 * over speech-to-text's, and names given again when the labels change. Removing turns once the
 * notes are done is covered by the cleanup suite.
 */
import { db } from '@sim/db'
import { meeting, meetingSegment, meetingSpeaker, meetingSpeakerTurn, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  appendMeetingLines,
  getMeeting,
  nameMeetingSpeaker,
  readMeetingTranscript,
  startMeeting,
  stopMeeting,
} from '@/lib/meetings/application/use-cases'
import {
  addMember,
  addOrganization,
  as,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import type { LineSpeaker, TranscriptLine } from '@/lib/meetings/recording'
import { assignAppNames } from '@/lib/meetings/speaker-turns'
import type { SpeakerTurn } from '@/lib/meetings/voice-names'

vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
})
/** Stopping starts a summary, which has a suite of its own. */
vi.mock('@/lib/meetings/summary/start', () => ({ startSummary: vi.fn() }))
vi.mock('@/lib/meetings/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/meetings/constants')>()),
  MEETING_SPEAKER_TURNS_MAX: 4,
}))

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

async function start(): Promise<string> {
  const { id } = await startMeeting.execute({
    principal: as(owner),
    input: {
      organizationId,
      id: generateId(),
      timeZone: 'America/Los_Angeles',
      deviceId: 'mac-1',
      takeover: false,
    },
  })
  return id
}

/** One line of the other people, `Speaker N` from `startMs` for four seconds. */
const heard = (seq: number, label: string, startMs: number): [TranscriptLine, LineSpeaker] => [
  {
    seq,
    capture: 1,
    kind: 'speech',
    track: 'others',
    text: `line ${seq}`,
    startMs,
    endMs: startMs + 4_000,
  },
  { seq, label },
]
const shown = (name: string, startMs: number, endMs = startMs + 4_000): SpeakerTurn => ({
  kind: 'speaking',
  name,
  startMs,
  endMs,
})

function upload(
  meetingId: string,
  input: {
    lines?: TranscriptLine[]
    speakers?: LineSpeaker[]
    speakerNames?: { label: string; name: string }[]
    speakerTurns?: SpeakerTurn[]
  }
) {
  return appendMeetingLines.execute({
    principal: as(owner),
    input: { organizationId, meetingId, lines: [], ...input },
  })
}

/** Dana speaks first and Sam next, as Speaker 1 and Speaker 2. */
async function twoVoices(): Promise<string> {
  const id = await start()
  const [first, firstLabel] = heard(1, 'Speaker 1', 0)
  const [second, secondLabel] = heard(2, 'Speaker 2', 5_000)
  await upload(id, { lines: [first, second] })
  await upload(id, { speakers: [firstLabel, secondLabel] })
  return id
}

const speakersOf = async (meetingId: string) =>
  (await getMeeting.execute({ principal: as(owner), input: { organizationId, meetingId } }))
    .speakers
const namesOf = async (meetingId: string) =>
  (
    await readMeetingTranscript.execute({
      principal: as(owner),
      input: { organizationId, meetingId },
    })
  ).lines.map((line) => line.speakerName)
const turnCount = (meetingId: string) =>
  db.$count(meetingSpeakerTurn, eq(meetingSpeakerTurn.meetingId, meetingId))
const give = (meetingId: string, label: string, name: string | null) =>
  nameMeetingSpeaker.execute({
    principal: as(owner),
    input: { organizationId, meetingId, label, name },
  })

describe('naming voices after the meeting app', () => {
  it('names each voice after who was shown speaking, and keeps a turn sent twice once', async () => {
    const id = await twoVoices()
    const turns = [shown('Dana', 0), shown('Sam', 5_000)]
    await upload(id, { speakerTurns: turns })
    await upload(id, { speakerTurns: turns })
    expect(await turnCount(id)).toBe(2)
    expect(await namesOf(id)).toEqual(['Dana', 'Sam'])
    // Any name the owner did not give reads as inferred, as pages open on older builds expect.
    expect(await speakersOf(id)).toEqual([
      { label: 'Speaker 1', name: 'Dana', source: 'inferred' },
      { label: 'Speaker 2', name: 'Sam', source: 'inferred' },
    ])
  })

  it("puts the owner's name over the app's, and the app's over speech-to-text's", async () => {
    const id = await twoVoices()
    await upload(id, { speakerNames: [{ label: 'Speaker 1', name: 'Diana' }] })
    expect(await namesOf(id)).toEqual(['Diana', null])
    await upload(id, { speakerTurns: [shown('Dana Kim', 0)] })
    expect(await namesOf(id)).toEqual(['Dana Kim', null])
    await upload(id, { speakerNames: [{ label: 'Speaker 1', name: 'Diane' }] })
    expect(await namesOf(id)).toEqual(['Dana Kim', null])

    await give(id, 'Speaker 1', 'Dana K.')
    expect((await speakersOf(id))[0]).toEqual({
      label: 'Speaker 1',
      name: 'Dana K.',
      source: 'owner',
    })
    await give(id, 'Speaker 1', null)
    expect((await speakersOf(id))[0]).toEqual({
      label: 'Speaker 1',
      name: 'Dana Kim',
      source: 'inferred',
    })
  })

  it("never gives a voice the owner's name, or a word of it, however it is spelled", async () => {
    await db.update(user).set({ name: 'Mary-Kate O’Connor' }).where(eq(user.id, owner))
    const id = await twoVoices()
    await upload(id, {
      speakerNames: [
        { label: 'Speaker 1', name: "Mary-Kate O'Connor" },
        { label: 'Speaker 2', name: 'Kate' },
      ],
    })
    expect(await namesOf(id)).toEqual([null, null])
    await upload(id, { speakerNames: [{ label: 'Speaker 2', name: 'Kate Lindqvist' }] })
    expect(await namesOf(id)).toEqual([null, 'Kate Lindqvist'])
  })

  it('keeps the app name when the owner takes back a name on a voice with no other', async () => {
    const id = await twoVoices()
    await upload(id, { speakerTurns: [shown('Sam', 5_000)] })
    await give(id, 'Speaker 2', 'Samuel')
    await give(id, 'Speaker 2', null)
    expect(await namesOf(id)).toEqual([null, 'Sam'])
  })

  it('names voices labelled after the last turns came, when the recording stops', async () => {
    const id = await start()
    const [first, firstLabel] = heard(1, 'Speaker 1', 0)
    await upload(id, { lines: [first] })
    await upload(id, { speakerTurns: [shown('Dana', 0)] })
    expect(await namesOf(id)).toEqual([null])
    await upload(id, { speakers: [firstLabel] })
    await stopMeeting.execute({
      principal: as(owner),
      input: { organizationId, meetingId: id, capture: 1 },
    })
    expect(await namesOf(id)).toEqual(['Dana'])
    expect(await turnCount(id)).toBe(1)
  })

  it('names the voices again when the transcript is labelled anew, and only from clear evidence', async () => {
    const id = await twoVoices()
    await upload(id, {
      speakerNames: [{ label: 'Speaker 2', name: 'Sammy' }],
      speakerTurns: [shown('Dana', 0), shown('Sam', 5_000)],
    })
    expect(await namesOf(id)).toEqual(['Dana', 'Sam'])

    // As a second transcription might: one voice for both lines.
    await db
      .update(meetingSegment)
      .set({ speakerLabel: 'Speaker 1' })
      .where(eq(meetingSegment.meetingId, id))
    await db.transaction((tx) => assignAppNames(tx, id))
    await db.transaction((tx) => assignAppNames(tx, id))
    const rows = await db
      .select({
        label: meetingSpeaker.label,
        appName: meetingSpeaker.appName,
        inferredName: meetingSpeaker.inferredName,
      })
      .from(meetingSpeaker)
      .where(eq(meetingSpeaker.meetingId, id))
      .orderBy(meetingSpeaker.label)
    // Half Dana, half Sam: no name is clear. Speaker 2 now holds no line, so its name stands.
    expect(rows).toEqual([{ label: 'Speaker 2', appName: 'Sam', inferredName: 'Sammy' }])
    expect(await namesOf(id)).toEqual([null, null])
  })

  it('keeps no more turns than a meeting holds', async () => {
    const id = await twoVoices()
    await upload(id, {
      speakerTurns: Array.from({ length: 6 }, (_, i) => shown('Dana', i * 10_000, i * 10_000 + 1)),
    })
    expect(await turnCount(id)).toBe(4)
    await upload(id, { speakerTurns: [shown('Sam', 100_000)] })
    expect(await turnCount(id)).toBe(4)
  })

  it('names voices from turns that come after the notes, keeping them for labels still to come', async () => {
    const id = await twoVoices()
    // Ended while its Mac was away, so it still takes what the Mac sends when it is back.
    await db
      .update(meeting)
      .set({ status: 'ready', endedBy: 'watchdog', endedAt: new Date() })
      .where(eq(meeting.id, id))
    await upload(id, { speakerTurns: [shown('Dana', 0)] })
    expect(await namesOf(id)).toEqual(['Dana', null])
    // Later label batches name from them too; the cleanup sweep removes them after.
    expect(await turnCount(id)).toBe(1)
  })

  it('does nothing for a meeting the app showed nobody in', async () => {
    const id = await twoVoices()
    await db.transaction((tx) => assignAppNames(tx, id))
    expect(
      await db.$count(
        meetingSpeaker,
        and(eq(meetingSpeaker.meetingId, id), eq(meetingSpeaker.label, 'Speaker 1'))
      )
    ).toBe(0)
  })
})
