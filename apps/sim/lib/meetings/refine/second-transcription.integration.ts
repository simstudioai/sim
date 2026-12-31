/**
 * Transcribing a meeting again after Stop, on real PostgreSQL and real local storage, with a stand-in
 * ElevenLabs answering over HTTP: what a Stop holds back, how audio arrives, how a capture's lines
 * are replaced, and every way it falls back to the live transcript with the summary on time.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { db } from '@sim/db'
import {
  meeting,
  meetingAudio,
  meetingPassage,
  meetingSegment,
  meetingSpeaker,
  outboxEvent,
  usageLog,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const gate = vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
  return {
    available: true,
    included: false as boolean | null,
    limits: vi.fn(),
    trigger: false,
    dispatch: vi.fn(),
  }
})
/** This deployment stores files locally, which ElevenLabs could not read; here it need not. */
vi.mock('@/lib/meetings/refine/availability', () => ({
  isBatchRefinementAvailable: () => gate.available,
}))
/** Signing is the storage provider's own business; local storage has no signed URLs to give. */
vi.mock('@/lib/meetings/refine/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/meetings/refine/storage')>()),
  signAudioUploads: async (uploads: { track: string; storageKey: string }[]) =>
    uploads.map(({ track, storageKey }) => ({
      track,
      url: `https://storage.test/${storageKey}`,
      headers: {},
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    })),
  audioReadUrl: async (storageKey: string) => `https://storage.test/${storageKey}`,
}))
/** Starting work after commit has suites of its own; here what is due is read from the outbox. */
vi.mock('@/lib/meetings/summary/start', () => ({ startSummary: vi.fn() }))
vi.mock('@/lib/meetings/refine/start', () => ({ startRefinement: vi.fn() }))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/feature-flags')>()),
  isFeatureKnownEnabled: async (flag: string) => flag === 'meetings' || gate.included,
}))
vi.mock('@/lib/core/config/trigger-availability', () => ({
  isTriggerAvailable: () => gate.trigger,
}))
vi.mock('@trigger.dev/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@trigger.dev/sdk')>()
  return { ...actual, tasks: { ...actual.tasks, trigger: gate.dispatch } }
})
vi.mock('@/lib/billing/core/attribution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/core/attribution')>()),
  checkAttributedUsageLimits: gate.limits,
}))

import { stopMeetingContract } from '@/lib/api/contracts/meetings'
import { getCostMultiplier } from '@/lib/core/config/env-flags'
import {
  appendMeetingLines,
  nameMeetingSpeaker,
  reportMeetingAudio,
  resumeMeeting,
  startMeeting,
  stopMeeting,
} from '@/lib/meetings/application/use-cases'
import {
  addMember,
  addOrganization,
  ago,
  as,
  backdate,
  deliver,
  HOUR_MS,
  MINUTE_MS,
  outboxEvents,
  removeFixtures,
  waitForBlockedQuery,
} from '@/lib/meetings/fixtures.test-helpers'
import type { TranscriptLine } from '@/lib/meetings/recording'
import { MEETING_AUDIO_MAX_AGE_MS } from '@/lib/meetings/refine/constants'
import {
  MEETING_BATCH_USAGE_EVENT,
  MEETING_REFINE_EVENT,
  refineRequestSchema,
} from '@/lib/meetings/refine/event'
import { refineMeeting } from '@/lib/meetings/refine/run'
import { uploadIdOf } from '@/lib/meetings/refine/schedule'
import { deleteAudio } from '@/lib/meetings/refine/storage'
import { deleteStaleMeetingAudio } from '@/lib/meetings/refine/sweep'
import { updateMeetingSettings } from '@/lib/meetings/settings'
import { MEETING_SUMMARY_EVENT } from '@/lib/meetings/summary/event'
import { headProviderObject, writeLocalPutObject } from '@/lib/uploads/upload-session/provider'

const MAC = 'mac-1'
const SECOND_MS = 1_000
const AUDIO_BYTES = 4_096
/** A summary asked for at once still leaves notes typed just before Stop their few seconds. */
const NOTES_WINDOW_MS = 6 * SECOND_MS

interface StubWord {
  text: string
  start: number
  end: number
  speaker_id?: string
}

/** ElevenLabs as the tests say it answers: words for a track, or a refusal. */
const elevenLabs = {
  requests: [] as { url: string; form: FormData }[],
  answer: (_form: FormData): { status: number; body: unknown } => ({ status: 200, body: {} }),
}
let server: Server
let endpoint: string

let organizationId: string
let owner: string

/** A transcription's answer: a word every half second over `[fromS, toS)`, by one voice. */
function spoken(text: string, fromS: number, speaker?: string): StubWord[] {
  return text.split(' ').map((word, index) => ({
    text: word,
    start: fromS + index * 0.4,
    end: fromS + index * 0.4 + 0.3,
    ...(speaker ? { speaker_id: speaker } : {}),
  }))
}
const answerWith = (byTrack: { me: StubWord[]; others: StubWord[] }) => {
  elevenLabs.answer = (form) => ({
    status: 200,
    body: {
      language_code: 'en',
      text: '',
      words: (form.get('diarize') === 'true' ? byTrack.others : byTrack.me).flatMap((word) => [
        { ...word, type: 'word' },
        { text: ' ', start: word.end, end: word.end, type: 'spacing' },
      ]),
    },
  })
}

const line = (seq: number, overrides: Partial<TranscriptLine>): TranscriptLine => ({
  seq,
  capture: 1,
  kind: 'speech',
  track: 'others',
  text: '',
  startMs: 0,
  endMs: 0,
  ...overrides,
})
/** What was heard live: two voices on the call, the owner between them, and a moment lost. */
const LIVE = [
  line(0, { text: 'hello from the live alice', startMs: 0, endMs: 2_000 }),
  line(1, { track: 'me', text: 'live owner answers here', startMs: 5_000, endMs: 7_000 }),
  line(2, { text: 'live bob replies now', startMs: 10_000, endMs: 12_000 }),
  line(3, { track: 'me', kind: 'gap', startMs: 15_000, endMs: 16_000 }),
]
const REFINED = {
  others: [
    ...spoken('hello from refined Alice', 0, 'speaker_0'),
    ...spoken('refined Bob replies now', 10, 'speaker_1'),
  ],
  me: spoken('refined owner answers here', 5),
}

async function start(): Promise<string> {
  const { id } = await startMeeting.execute({
    principal: as(owner),
    input: { organizationId, id: generateId(), timeZone: 'UTC', deviceId: MAC, takeover: false },
  })
  // Lines fall within a capture that has gone on a while.
  await backdate(id, { startedAt: ago(10 * MINUTE_MS), lastHeartbeatAt: new Date() })
  await appendMeetingLines.execute({
    principal: as(owner),
    input: {
      organizationId,
      meetingId: id,
      lines: LIVE,
      speakers: [
        { seq: 0, label: 'Speaker 1' },
        { seq: 2, label: 'Speaker 2' },
      ],
    },
  })
  return id
}

const BOTH = [
  { track: 'me' as const, bytes: AUDIO_BYTES },
  { track: 'others' as const, bytes: AUDIO_BYTES },
]
const stop = (meetingId: string, audio = BOTH, capture = 1) =>
  stopMeeting.execute({
    principal: as(owner),
    input: {
      organizationId,
      meetingId,
      capture,
      ...(audio.length > 0 ? { audio: { tracks: audio } } : {}),
    },
  })

const audioRows = (meetingId: string) =>
  db
    .select()
    .from(meetingAudio)
    .where(eq(meetingAudio.meetingId, meetingId))
    .orderBy(asc(meetingAudio.track))

/** Every object a test stored, so none outlives it, whatever the test left behind. */
const storedKeys = new Set<string>()

/** Puts a track's audio where its upload goes, as the recorder's PUT does. */
async function putAudio(meetingId: string, track: 'me' | 'others', bytes = AUDIO_BYTES) {
  const [row] = (await audioRows(meetingId)).filter((each) => each.track === track)
  storedKeys.add(row.storageKey)
  await writeLocalPutObject({
    uploadId: uploadIdOf(row.storageKey),
    key: row.storageKey,
    body: new Blob([new Uint8Array(bytes)]).stream(),
    expectedSize: bytes,
    contentType: 'audio/ogg',
    metadata: {},
  })
  return row.storageKey
}

const report = (
  meetingId: string,
  track: 'me' | 'others',
  outcome: 'uploaded' | 'unavailable' = 'uploaded'
) =>
  reportMeetingAudio.execute({
    principal: as(owner),
    input: {
      organizationId,
      meetingId,
      capture: 1,
      track,
      outcome,
      ...(outcome === 'uploaded'
        ? {
            bytes: AUDIO_BYTES,
            durationMs: 20 * SECOND_MS,
            timeline: [{ fileMs: 0, meetingMs: 0 }],
          }
        : {}),
    },
  })

async function upload(meetingId: string, tracks: ('me' | 'others')[] = ['me', 'others']) {
  for (const track of tracks) {
    await putAudio(meetingId, track)
    expect(await report(meetingId, track)).toEqual({ accepted: true })
  }
}

async function refine(meetingId: string, lastAttempt = false) {
  const [event] = await outboxEvents(MEETING_REFINE_EVENT, 'meetingId', meetingId)
  await refineMeeting(refineRequestSchema.parse(event.payload), {
    lastAttempt,
    batchEndpoint: endpoint,
  })
}

const lines = (meetingId: string) =>
  db
    .select()
    .from(meetingSegment)
    .where(eq(meetingSegment.meetingId, meetingId))
    .orderBy(asc(meetingSegment.seq))

async function meetingState(meetingId: string) {
  const [row] = await db.select().from(meeting).where(eq(meeting.id, meetingId))
  return row
}

/** How long from now the summary the meeting waits for is due. */
async function summaryDueInMs(meetingId: string): Promise<number> {
  const { summaryRequestId } = await meetingState(meetingId)
  const [event] = await db
    .select()
    .from(outboxEvent)
    .where(eq(outboxEvent.id, summaryRequestId ?? ''))
  expect(event?.status).toBe('pending')
  return event.availableAt.getTime() - Date.now()
}

const pendingSummaries = async (meetingId: string) =>
  (await outboxEvents(MEETING_SUMMARY_EVENT, 'meetingId', meetingId)).filter(
    ({ status }) => status === 'pending'
  )

const stored = async (key: string) =>
  (await headProviderObject({ provider: 'local', key, context: 'meeting-audio' })) !== null

const passagesWith = (meetingId: string, word: string) =>
  db.$count(
    meetingPassage,
    and(
      eq(meetingPassage.meetingId, meetingId),
      sql`${meetingPassage.search} @@ to_tsquery('simple', ${word})`
    )
  )

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', async () => {
      const form = await new Response(Buffer.concat(chunks), {
        headers: { 'content-type': request.headers['content-type'] ?? '' },
      }).formData()
      elevenLabs.requests.push({ url: request.url ?? '', form })
      const { status, body } = elevenLabs.answer(form)
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/speech-to-text`
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

beforeEach(async () => {
  gate.available = true
  gate.included = false
  gate.limits.mockReset().mockResolvedValue({ isExceeded: false })
  gate.trigger = false
  gate.dispatch.mockReset()
  elevenLabs.requests = []
  answerWith(REFINED)
  organizationId = await addOrganization()
  owner = await addMember(organizationId, 'owner')
})

afterEach(async () => {
  await Promise.all([...storedKeys].map((key) => deleteAudio(key)))
  storedKeys.clear()
  await removeFixtures()
})

describe('stopping a recording whose audio the recorder kept', () => {
  it('summarizes as it always has when the recorder sends no audio', async () => {
    const id = await start()
    const stopped = await stop(id, [])
    expect(stopped.uploads).toBeNull()
    expect(await audioRows(id)).toEqual([])
    expect(await summaryDueInMs(id)).toBeLessThan(10 * SECOND_MS)
  })

  it('summarizes as it always has when the organization turned it off', async () => {
    await updateMeetingSettings(organizationId, { transcriptRefinement: false })
    const id = await start()
    expect((await stop(id)).uploads).toBeNull()
    expect(await audioRows(id)).toEqual([])
    expect(await summaryDueInMs(id)).toBeLessThan(10 * SECOND_MS)
  })

  it('summarizes as it always has when the organization is out of usage', async () => {
    gate.limits.mockResolvedValue({ isExceeded: true, message: 'Out of usage' })
    const id = await start()
    expect((await stop(id)).uploads).toBeNull()
    expect(await audioRows(id)).toEqual([])
    expect(await summaryDueInMs(id)).toBeLessThan(10 * SECOND_MS)
  })

  it('holds the summary back for the audio, asks for it, and asks again when the reply is lost', async () => {
    const id = await start()
    const first = await stop(id)
    expect(first.uploads?.map(({ track }) => track).sort()).toEqual(['me', 'others'])
    const rows = await audioRows(id)
    expect(rows.map(({ status }) => status)).toEqual(['awaiting_upload', 'awaiting_upload'])
    expect(rows.map(({ byteSize }) => byteSize)).toEqual([AUDIO_BYTES, AUDIO_BYTES])
    const due = await summaryDueInMs(id)
    expect(due).toBeGreaterThan(14 * MINUTE_MS)
    expect(due).toBeLessThanOrEqual(15 * MINUTE_MS)
    const [refineEvent] = await outboxEvents(MEETING_REFINE_EVENT, 'meetingId', id)
    expect(refineEvent.availableAt.getTime() - Date.now()).toBeGreaterThan(4 * MINUTE_MS)

    const again = await stop(id)
    expect(again.uploads?.map(({ url }) => url).sort()).toEqual(
      first.uploads?.map(({ url }) => url).sort()
    )
    expect(await audioRows(id)).toHaveLength(2)
    expect(await outboxEvents(MEETING_REFINE_EVENT, 'meetingId', id)).toHaveLength(1)
    expect(await pendingSummaries(id)).toHaveLength(1)
  })

  it('reads an older recorder’s Stop, which says nothing of audio', () => {
    expect(stopMeetingContract.body?.safeParse({ capture: 1 }).success).toBe(true)
  })
})

describe('receiving the audio', () => {
  it('starts the transcription at once when the last track is in', async () => {
    const id = await start()
    await stop(id)
    await upload(id, ['me'])
    const [waiting] = await outboxEvents(MEETING_REFINE_EVENT, 'meetingId', id)
    expect(waiting.availableAt.getTime()).toBeGreaterThan(Date.now())
    await upload(id, ['others'])
    const [due] = await outboxEvents(MEETING_REFINE_EVENT, 'meetingId', id)
    expect(due.availableAt.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('keeps audio two overlapping reports of the same upload both told of', async () => {
    const id = await start()
    await stop(id)
    const key = await putAudio(id, 'me')
    expect(await Promise.all([report(id, 'me'), report(id, 'me')])).toEqual([
      { accepted: true },
      { accepted: true },
    ])
    expect(await stored(key)).toBe(true)
    expect((await audioRows(id)).map(({ status }) => status)).toEqual([
      'uploaded',
      'awaiting_upload',
    ])
  })

  it('refuses audio that is not the upload it waits for, and deletes it', async () => {
    const id = await start()
    await stop(id)
    expect(await report(id, 'me')).toEqual({ accepted: false })
    const key = await putAudio(id, 'others', AUDIO_BYTES - 1)
    expect(await report(id, 'others')).toEqual({ accepted: false })
    expect(await stored(key)).toBe(false)
    expect((await audioRows(id)).map(({ status }) => status)).toEqual(['failed', 'failed'])
  })
})

describe('replacing a capture’s lines', () => {
  it('replaces them in the order they were said, after every number the meeting had', async () => {
    const id = await start()
    await stop(id)
    const keys = [await putAudio(id, 'me'), await putAudio(id, 'others')]
    await report(id, 'me')
    await report(id, 'others')
    await refine(id)

    const after = await lines(id)
    expect(after.map(({ seq }) => seq)).toEqual([4, 5, 6, 7])
    expect(
      after.map(({ kind, track, text, speakerLabel }) => [kind, track, text, speakerLabel])
    ).toEqual([
      ['speech', 'others', 'hello from refined Alice', 'Speaker 1'],
      ['speech', 'me', 'refined owner answers here', null],
      ['speech', 'others', 'refined Bob replies now', 'Speaker 2'],
      ['gap', 'me', '', null],
    ])
    expect(await passagesWith(id, 'refined')).toBe(1)
    expect(await passagesWith(id, 'live')).toBe(0)
    expect((await meetingState(id)).transcriptRevision).toBe(1)
    expect(await summaryDueInMs(id)).toBeLessThanOrEqual(NOTES_WINDOW_MS)
    expect(await pendingSummaries(id)).toHaveLength(1)
    for (const key of keys) expect(await stored(key)).toBe(false)
    // Their upload URLs can still write, so the sweep deletes them again.
    expect(
      (await audioRows(id)).map(({ status, objectDeletedAt }) => [status, !!objectDeletedAt])
    ).toEqual([
      ['transcribed', false],
      ['transcribed', false],
    ])

    const request = elevenLabs.requests.find(({ form }) => form.get('diarize') === 'true')
    expect(request?.url).not.toContain('enable_logging')
    expect(request?.form.get('source_url')).toMatch(/^https:\/\/storage\.test\/meeting-audio\//)
    expect(request?.form.get('cloud_storage_url')).toBeNull()
    expect(request?.form.get('model_id')).toBe('scribe_v3')
    expect(request?.form.get('infer_speaker_names')).toBeNull()
    const mine = elevenLabs.requests.find(({ form }) => form.get('diarize') !== 'true')
    expect(mine?.form.get('diarize')).toBeNull()
  })

  it('keeps a track’s few live lines when its second transcription heard nothing at all', async () => {
    answerWith({ me: REFINED.me, others: [] })
    const id = await start()
    await stop(id)
    await upload(id)
    await refine(id)
    const after = await lines(id)
    expect(after.filter(({ track }) => track === 'others').map(({ text }) => text)).toEqual([
      'hello from the live alice',
      'live bob replies now',
    ])
    expect(after.find(({ track }) => track === 'me')?.text).toBe('refined owner answers here')
    expect((await audioRows(id)).map(({ status }) => status)).toEqual(['transcribed', 'failed'])
  })

  it('keeps a track’s live lines when its second transcription heard far less', async () => {
    const id = await start()
    await appendMeetingLines.execute({
      principal: as(owner),
      input: {
        organizationId,
        meetingId: id,
        lines: [
          line(4, { text: Array(60).fill('word').join(' '), startMs: 20_000, endMs: 50_000 }),
        ],
        speakers: [{ seq: 4, label: 'Speaker 2' }],
      },
    })
    await stop(id)
    await upload(id)
    await refine(id)
    const after = await lines(id)
    expect(after.filter(({ track }) => track === 'others').map(({ text }) => text)).toEqual([
      'hello from the live alice',
      'live bob replies now',
      Array(60).fill('word').join(' '),
    ])
    expect(after.find(({ track }) => track === 'me')?.text).toBe('refined owner answers here')
    expect(Math.min(...after.map(({ seq }) => seq))).toBe(5)
    expect((await audioRows(id)).map(({ status }) => status)).toEqual(['transcribed', 'failed'])
  })

  it('keeps the name its owner gave a voice, and labels a voice nobody heard live afresh', async () => {
    const id = await start()
    await nameMeetingSpeaker.execute({
      principal: as(owner),
      input: { organizationId, meetingId: id, label: 'Speaker 1', name: 'Alice Owner-Named' },
    })
    await appendMeetingLines.execute({
      principal: as(owner),
      input: {
        organizationId,
        meetingId: id,
        lines: [],
        speakerNames: [{ label: 'Speaker 2', name: 'Bobby Inferred' }],
      },
    })
    answerWith({
      me: REFINED.me,
      others: [...REFINED.others, ...spoken('a third voice joins', 30, 'speaker_9')],
    })
    await stop(id)
    await upload(id)
    await refine(id)
    const after = await lines(id)
    expect(after.find(({ text }) => text.includes('Alice'))?.speakerLabel).toBe('Speaker 1')
    expect(after.find(({ text }) => text.includes('third'))?.speakerLabel).toBe('Speaker 3')
    const names = await db
      .select({
        label: meetingSpeaker.label,
        owner: meetingSpeaker.ownerName,
        inferred: meetingSpeaker.inferredName,
      })
      .from(meetingSpeaker)
      .where(eq(meetingSpeaker.meetingId, id))
      .orderBy(asc(meetingSpeaker.label))
    expect(names).toEqual([
      { label: 'Speaker 1', owner: 'Alice Owner-Named', inferred: null },
      { label: 'Speaker 2', owner: null, inferred: 'Bobby Inferred' },
    ])
  })

  it('keeps the meeting app’s name for a voice no line holds any more, and forgets only guesses', async () => {
    const id = await start()
    await db.insert(meetingSpeaker).values([
      { meetingId: id, label: 'Speaker 7', appName: 'Zoe App', inferredName: 'Zoe Guess' },
      { meetingId: id, label: 'Speaker 8', inferredName: 'Only A Guess' },
    ])
    answerWith(REFINED)
    await stop(id)
    await upload(id)
    await refine(id)
    const names = await db
      .select({
        label: meetingSpeaker.label,
        app: meetingSpeaker.appName,
        inferred: meetingSpeaker.inferredName,
      })
      .from(meetingSpeaker)
      .where(eq(meetingSpeaker.meetingId, id))
      .orderBy(asc(meetingSpeaker.label))
    expect(names).toEqual([{ label: 'Speaker 7', app: 'Zoe App', inferred: null }])
  })

  it('names the voices it labels anew after who the meeting app showed speaking', async () => {
    const id = await start()
    await appendMeetingLines.execute({
      principal: as(owner),
      input: {
        organizationId,
        meetingId: id,
        lines: [],
        speakerTurns: [
          { kind: 'speaking', name: 'Alice App', startMs: 0, endMs: 5_000 },
          { kind: 'speaking', name: 'Bob App', startMs: 10_000, endMs: 15_000 },
        ],
      },
    })
    answerWith({
      me: REFINED.me,
      others: [
        ...spoken('hello from refined Alice who talks for a good few seconds', 0, 'speaker_0'),
        ...spoken('refined Bob replies now and keeps on talking a while', 10, 'speaker_1'),
      ],
    })
    await stop(id)
    await upload(id)
    await refine(id)
    const after = await db
      .select({ text: meetingSegment.text, name: meetingSpeaker.appName })
      .from(meetingSegment)
      .leftJoin(
        meetingSpeaker,
        and(
          eq(meetingSpeaker.meetingId, meetingSegment.meetingId),
          eq(meetingSpeaker.label, meetingSegment.speakerLabel)
        )
      )
      .where(and(eq(meetingSegment.meetingId, id), eq(meetingSegment.track, 'others')))
    expect(after.find(({ text }) => text.includes('Alice'))?.name).toBe('Alice App')
    expect(after.find(({ text }) => text.includes('Bob'))?.name).toBe('Bob App')
  })

  it('numbers what a resumed capture records after the lines it replaced', async () => {
    const id = await start()
    await stop(id)
    await upload(id)
    await refine(id)
    const resumed = await resumeMeeting.execute({
      principal: as(owner),
      input: { organizationId, meetingId: id, capture: 2, deviceId: MAC },
    })
    expect(resumed.nextSeq).toBe(8)
    expect(resumed.nextSpeaker).toBe(3)
  })
})

describe('falling back to the live transcript', () => {
  it('replaces nothing once the meeting is resumed, and deletes its audio', async () => {
    const id = await start()
    await stop(id)
    const keys = [await putAudio(id, 'me'), await putAudio(id, 'others')]
    await report(id, 'me')
    await report(id, 'others')
    await resumeMeeting.execute({
      principal: as(owner),
      input: { organizationId, meetingId: id, capture: 2, deviceId: MAC },
    })
    await refine(id)
    expect((await lines(id)).map(({ seq }) => seq)).toEqual([0, 1, 2, 3])
    for (const key of keys) expect(await stored(key)).toBe(false)
    expect(elevenLabs.requests).toEqual([])
  })

  it.each([
    { summary: 'being started', status: 'processing' as const, attempts: 0 },
    { summary: 'running on Trigger.dev', status: 'pending' as const, attempts: 1 },
  ])('replaces nothing once the summary is $summary', async ({ status, attempts }) => {
    const id = await start()
    await stop(id)
    await upload(id)
    const { summaryRequestId } = await meetingState(id)
    await db
      .update(outboxEvent)
      .set({ status, attempts, lockedAt: status === 'processing' ? new Date() : null })
      .where(eq(outboxEvent.id, summaryRequestId ?? ''))
    await refine(id)
    expect((await lines(id)).map(({ seq }) => seq)).toEqual([0, 1, 2, 3])
    expect((await meetingState(id)).summaryRequestId).toBe(summaryRequestId)
  })

  it('lets exactly one of the summary and the replacement go first', async () => {
    const id = await start()
    await stop(id)
    await upload(id)
    const { summaryRequestId } = await meetingState(id)
    let claimed: () => void = () => {}
    const claim = db.transaction(async (tx) => {
      await tx
        .select()
        .from(outboxEvent)
        .where(eq(outboxEvent.id, summaryRequestId ?? ''))
        .for('update')
      await new Promise<void>((resolve) => {
        claimed = resolve
      })
      await tx
        .update(outboxEvent)
        .set({ status: 'processing', lockedAt: new Date() })
        .where(eq(outboxEvent.id, summaryRequestId ?? ''))
    })
    const replacing = refine(id)
    await waitForBlockedQuery()
    claimed()
    await claim
    await replacing
    expect((await lines(id)).map(({ seq }) => seq)).toEqual([0, 1, 2, 3])
    expect(await pendingSummaries(id)).toEqual([])
  })

  it('asks for the summary at once when ElevenLabs refuses the audio', async () => {
    elevenLabs.answer = () => ({ status: 400, body: { detail: 'bad audio' } })
    const id = await start()
    await stop(id)
    const keys = [await putAudio(id, 'me'), await putAudio(id, 'others')]
    await report(id, 'me')
    await report(id, 'others')
    await refine(id)
    expect((await lines(id)).map(({ seq }) => seq)).toEqual([0, 1, 2, 3])
    expect(await summaryDueInMs(id)).toBeLessThanOrEqual(NOTES_WINDOW_MS)
    for (const key of keys) expect(await stored(key)).toBe(false)
    expect((await audioRows(id)).map(({ status }) => status)).toEqual(['failed', 'failed'])
  })

  it('tries again when ElevenLabs is down, until the last attempt', async () => {
    elevenLabs.answer = () => ({ status: 503, body: {} })
    const id = await start()
    await stop(id)
    await upload(id)
    await expect(refine(id)).rejects.toThrow()
    expect(await summaryDueInMs(id)).toBeGreaterThan(10 * MINUTE_MS)
    await refine(id, true)
    expect(await summaryDueInMs(id)).toBeLessThanOrEqual(NOTES_WINDOW_MS)
  })

  it('goes on without audio that never came', async () => {
    const id = await start()
    await stop(id)
    await refine(id)
    expect((await audioRows(id)).map(({ status }) => status)).toEqual(['abandoned', 'abandoned'])
    expect(await summaryDueInMs(id)).toBeLessThanOrEqual(NOTES_WINDOW_MS)
    expect(await report(id, 'me')).toEqual({ accepted: false })
  })

  it('goes on at once when the recorder says it will not upload', async () => {
    const id = await start()
    await stop(id)
    await report(id, 'me', 'unavailable')
    await report(id, 'others', 'unavailable')
    const [due] = await outboxEvents(MEETING_REFINE_EVENT, 'meetingId', id)
    expect(due.availableAt.getTime()).toBeLessThanOrEqual(Date.now())
    await deliver(due.id, MEETING_REFINE_EVENT)
    expect(await summaryDueInMs(id)).toBeLessThanOrEqual(NOTES_WINDOW_MS)
    expect(elevenLabs.requests).toEqual([])
  })
})

describe('transcribing again on Trigger.dev', () => {
  /** Delivers the capture's refine event now, as the outbox's next pass would. */
  async function deliverRefine(meetingId: string) {
    const [event] = await outboxEvents(MEETING_REFINE_EVENT, 'meetingId', meetingId)
    await db
      .update(outboxEvent)
      .set({ availableAt: new Date() })
      .where(eq(outboxEvent.id, event.id))
    await deliver(event.id, MEETING_REFINE_EVENT)
  }

  beforeEach(() => {
    gate.trigger = true
  })

  it('asks for one run there, and gives up on the last attempt when it never ran', async () => {
    const id = await start()
    await stop(id)
    await upload(id)
    await deliverRefine(id)
    expect(gate.dispatch).toHaveBeenCalledTimes(1)
    expect(elevenLabs.requests).toEqual([])
    expect(await summaryDueInMs(id)).toBeGreaterThan(10 * MINUTE_MS)

    await deliverRefine(id)
    const [first, second] = gate.dispatch.mock.calls.map(([, , options]) => options.idempotencyKey)
    expect(second).toBe(first)

    await deliverRefine(id)
    expect(gate.dispatch).toHaveBeenCalledTimes(2)
    expect(await summaryDueInMs(id)).toBeLessThanOrEqual(NOTES_WINDOW_MS)
    expect((await audioRows(id)).map(({ failureReason }) => failureReason)).toEqual([
      'never_finished',
      'never_finished',
    ])
  })

  it('starts it on the next attempt when Trigger.dev could not be reached', async () => {
    gate.dispatch.mockRejectedValueOnce(new Error('Trigger.dev is down'))
    const id = await start()
    await stop(id)
    await upload(id)
    await deliverRefine(id)
    await deliverRefine(id)
    expect(gate.dispatch).toHaveBeenCalledTimes(2)
    expect((await audioRows(id)).map(({ status }) => status)).toEqual(['uploaded', 'uploaded'])
    expect(await summaryDueInMs(id)).toBeGreaterThan(10 * MINUTE_MS)
  })

  it('leaves what its run did alone at the check-back', async () => {
    const id = await start()
    await stop(id)
    await upload(id)
    await deliverRefine(id)
    await refine(id)
    const refined = await lines(id)

    await deliverRefine(id)
    expect(gate.dispatch).toHaveBeenCalledTimes(1)
    expect(await lines(id)).toEqual(refined)
    expect((await audioRows(id)).map(({ status }) => status)).toEqual([
      'transcribed',
      'transcribed',
    ])
    expect(await pendingSummaries(id)).toHaveLength(1)
  })
})

describe('billing a second transcription', () => {
  async function billed(meetingId: string) {
    for (const event of await outboxEvents(MEETING_BATCH_USAGE_EVENT, 'meetingId', meetingId)) {
      await deliver(event.id, MEETING_BATCH_USAGE_EVENT)
      await deliver(event.id, MEETING_BATCH_USAGE_EVENT)
    }
    return db.select().from(usageLog).where(eq(usageLog.userId, owner))
  }

  it('bills each track used once, at the batch price with key terms', async () => {
    const id = await start()
    await stop(id)
    for (const track of ['me', 'others'] as const) await putAudio(id, track)
    for (const track of ['me', 'others'] as const) {
      await reportMeetingAudio.execute({
        principal: as(owner),
        input: {
          organizationId,
          meetingId: id,
          capture: 1,
          track,
          outcome: 'uploaded',
          bytes: AUDIO_BYTES,
          durationMs: HOUR_MS,
          timeline: [{ fileMs: 0, meetingMs: 0 }],
        },
      })
    }
    await refine(id)
    const usage = await billed(id)
    expect(usage).toHaveLength(2)
    for (const entry of usage) {
      expect(entry).toMatchObject({
        source: 'meeting',
        description: 'Meeting transcript refinement',
      })
      expect(Number(entry.cost)).toBeCloseTo(0.25 * getCostMultiplier(), 3)
    }
  })

  it('records an included organization’s at no cost', async () => {
    gate.included = true
    const id = await start()
    await stop(id)
    await upload(id)
    await refine(id)
    const usage = await billed(id)
    expect(usage.map(({ cost }) => Number(cost))).toEqual([0, 0])
  })
})

describe('the audio sweep', () => {
  it('deletes audio kept too long, and nothing younger', async () => {
    const old = await start()
    await stop(old)
    const oldKey = await putAudio(old, 'me')
    await db
      .update(meetingAudio)
      .set({ createdAt: ago(MEETING_AUDIO_MAX_AGE_MS + MINUTE_MS) })
      .where(eq(meetingAudio.meetingId, old))
    const young = await start()
    await stop(young)
    const youngKey = await putAudio(young, 'me')

    await deleteStaleMeetingAudio(AbortSignal.timeout(MINUTE_MS))
    expect(await stored(oldKey)).toBe(false)
    expect((await audioRows(old)).every(({ objectDeletedAt }) => objectDeletedAt !== null)).toBe(
      true
    )
    expect(await stored(youngKey)).toBe(true)
    expect((await audioRows(young)).every(({ objectDeletedAt }) => objectDeletedAt === null)).toBe(
      true
    )
  })

  it('deletes again audio an upload stored after it was first deleted', async () => {
    const id = await start()
    await stop(id)
    await upload(id)
    await refine(id)
    const lateKey = await putAudio(id, 'me')
    await db
      .update(meetingAudio)
      .set({ createdAt: ago(MEETING_AUDIO_MAX_AGE_MS + MINUTE_MS) })
      .where(eq(meetingAudio.meetingId, id))

    await deleteStaleMeetingAudio(AbortSignal.timeout(MINUTE_MS))
    expect(await stored(lateKey)).toBe(false)
    expect((await audioRows(id)).every(({ objectDeletedAt }) => objectDeletedAt !== null)).toBe(
      true
    )
  })
})
