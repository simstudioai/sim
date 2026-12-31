/**
 * What a meeting costs, against real PostgreSQL: how heartbeats add up to recorded time, that each
 * stretch is billed once however its capture ends and reopens, and when speech is refused.
 */
import { db } from '@sim/db'
import {
  meetingAttendee,
  meetingShare,
  organization,
  outboxEvent,
  usageLog,
  user,
} from '@sim/db/schema'
import { authMock, authMockFns, createMockRequest } from '@sim/testing'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const flags = vi.hoisted(() => ({ included: false as boolean | null }))
/** Speech settings a test changes; the rest of the environment is read once, at load. */
const speech = vi.hoisted(() => ({
  provider: undefined as string | undefined,
  openAIKey: undefined as string | undefined,
}))
const limits = vi.hoisted(() => ({ check: vi.fn() }))
vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
})
vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/core/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env')>()
  const changed: Record<string, () => string | undefined> = {
    SPEECH_TO_TEXT_PROVIDER: () => speech.provider,
    OPENAI_API_KEY: () => speech.openAIKey,
  }
  const env = new Proxy(actual.env, {
    get: (target, key) =>
      typeof key === 'string' && key in changed ? changed[key]() : Reflect.get(target, key),
  })
  return { ...actual, env }
})
/** Stopping starts a summary, which has a suite of its own. */
vi.mock('@/lib/meetings/summary/start', () => ({ startSummary: vi.fn() }))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  return {
    ...actual,
    isFeatureKnownEnabled: async (flag: string) => flag === 'meetings' || flags.included,
  }
})
vi.mock('@/lib/billing/core/attribution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/core/attribution')>()),
  checkAttributedUsageLimits: limits.check,
}))

import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import {
  recordMeetingHeartbeat,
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
  meetingRow,
  MINUTE_MS,
  outboxEvents,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import { endAbandonedRecordings, recordSpeechModel } from '@/lib/meetings/recording'
import { MEETING_USAGE_EVENT } from '@/lib/meetings/usage-event'
import { POST as HEARTBEAT } from '@/app/api/organizations/[id]/meetings/[meetingId]/heartbeat/route'
import { POST } from '@/app/api/organizations/[id]/meetings/[meetingId]/speech-session/route'

const SECOND_MS = 1_000

let organizationId: string
let owner: string

const start = async (deviceId = 'mac-1', takeover = false) =>
  (
    await startMeeting.execute({
      principal: as(owner),
      input: { organizationId, id: generateId(), timeZone: 'UTC', deviceId, takeover },
    })
  ).id
const beat = (meetingId: string, status: 'recording' | 'paused' = 'recording') =>
  recordMeetingHeartbeat.execute({
    principal: as(owner),
    input: { organizationId, meetingId, capture: 1, status },
  })
const stop = (meetingId: string) =>
  stopMeeting.execute({ principal: as(owner), input: { organizationId, meetingId, capture: 1 } })
/** Moves the last heartbeat back, as if this much time had passed since it. */
const silence = (meetingId: string, ms: number) => backdate(meetingId, { lastHeartbeatAt: ago(ms) })
const seconds = (ms: number) => Math.floor(ms / SECOND_MS)
const recordedSeconds = async (id: string) => seconds((await meetingRow(id)).recordedMs)
const usageEvents = (meetingId: string) => outboxEvents(MEETING_USAGE_EVENT, 'meetingId', meetingId)
async function usageOf(meetingId: string) {
  for (const event of await usageEvents(meetingId)) await deliver(event.id, MEETING_USAGE_EVENT)
  return db.select().from(usageLog).where(eq(usageLog.userId, owner))
}

function openSession(
  meetingId: string,
  body: { capture?: number; track?: 'me' | 'others'; protocols?: string[] } = {},
  userId = owner
) {
  authMockFns.mockGetSession.mockResolvedValue({ user: { id: userId }, session: { id: 'session' } })
  return POST(createMockRequest('POST', { capture: 1, track: 'me', ...body }), {
    params: Promise.resolve({ id: organizationId, meetingId }),
  })
}

function sendHeartbeat(meetingId: string) {
  authMockFns.mockGetSession.mockResolvedValue({ user: { id: owner }, session: { id: 'session' } })
  return HEARTBEAT(createMockRequest('POST', { capture: 1, status: 'recording' }), {
    params: Promise.resolve({ id: organizationId, meetingId }),
  })
}

beforeEach(async () => {
  flags.included = false
  limits.check.mockReset().mockResolvedValue({ isExceeded: false })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ token: 'single-use' }))
  )
  organizationId = await addOrganization()
  await addMember(organizationId, 'owner')
  owner = await addMember(organizationId)
})

afterEach(async () => {
  speech.provider = undefined
  speech.openAIKey = undefined
  vi.unstubAllGlobals()
  await db.delete(outboxEvent).where(eq(outboxEvent.eventType, MEETING_USAGE_EVENT))
  await removeFixtures()
})

afterAll(() => {
  vi.unstubAllEnvs()
})

describe('recorded time', () => {
  it('adds the time between heartbeats, but never much for ones that were missed', async () => {
    const id = await start()
    await silence(id, 30 * SECOND_MS)
    await beat(id)
    expect(await recordedSeconds(id)).toBe(30)
    await silence(id, 5 * MINUTE_MS)
    await beat(id)
    expect(await recordedSeconds(id)).toBe(90)
  })

  it('counts up to a pause and nothing while paused', async () => {
    const id = await start()
    await silence(id, 20 * SECOND_MS)
    await beat(id, 'paused')
    await silence(id, 40 * SECOND_MS)
    await beat(id, 'paused')
    await silence(id, 40 * SECOND_MS)
    await beat(id)
    expect(await recordedSeconds(id)).toBe(20)
    await silence(id, 10 * SECOND_MS)
    await beat(id)
    expect(await recordedSeconds(id)).toBe(30)
  })

  it('counts nothing while its Mac was gone', async () => {
    const id = await start()
    await silence(id, 11 * MINUTE_MS)
    await beat(id)
    expect(await recordedSeconds(id)).toBe(0)
    await silence(id, 11 * MINUTE_MS)
    await endAbandonedRecordings()
    await beat(id)
    expect(await recordedSeconds(id)).toBe(0)
  })
})

describe('billing', () => {
  it('bills both tracks of a stopped recording once, however often its record is delivered', async () => {
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS, lastHeartbeatAt: new Date() })
    await stop(id)
    await stop(id)
    const [first, ...rest] = await usageOf(id)
    expect(rest).toEqual([])
    expect(first).toMatchObject({
      source: 'meeting',
      category: 'fixed',
      billingEntityType: 'organization',
      billingEntityId: organizationId,
      workspaceId: null,
    })
    expect(Number(first.cost)).toBeCloseTo(0.44, 3)

    await db
      .update(outboxEvent)
      .set({ status: 'pending' })
      .where(eq(outboxEvent.eventType, MEETING_USAGE_EVENT))
    expect(await usageOf(id)).toHaveLength(1)
  })

  it('bills each stretch at the price of the model that heard it', async () => {
    chooseOpenAI()
    const id = await start()
    expect((await meetingRow(id)).sttModel).toBe('gpt-4o-mini-transcribe')
    await backdate(id, { recordedMs: HOUR_MS })
    // The operator moves the deployment back to ElevenLabs mid-meeting.
    speech.provider = undefined
    expect((await openSession(id)).status).toBe(200)
    expect((await meetingRow(id)).sttModel).toBe('scribe_v3_live+keyterms')
    await backdate(id, { recordedMs: 2 * HOUR_MS, lastHeartbeatAt: new Date() })
    await stop(id)
    const costs = (await usageOf(id)).map(({ cost }) => Number(cost)).sort((a, b) => a - b)
    expect(costs[0]).toBeCloseTo(0.36, 3)
    expect(costs[1]).toBeCloseTo(0.54, 3)
  })

  it('bills only the new time of a capture that was closed, reopened and closed again', async () => {
    const id = await start()
    await backdate(id, { recordedMs: 10 * MINUTE_MS, lastHeartbeatAt: ago(11 * MINUTE_MS) })
    await endAbandonedRecordings()
    await beat(id)
    await silence(id, 30 * SECOND_MS)
    await stop(id)
    await usageOf(id)
    const stretches = (await usageEvents(id)).map(({ payload }) => payload)
    expect(stretches).toEqual([
      expect.objectContaining({ fromMs: 0, toMs: 10 * MINUTE_MS }),
      expect.objectContaining({ fromMs: 10 * MINUTE_MS }),
    ])
    const { recordedMs } = await meetingRow(id)
    expect(seconds(recordedMs)).toBe(630)
    const total = (await usageOf(id)).reduce((sum, { cost }) => sum + Number(cost), 0)
    expect(total).toBeCloseTo((recordedMs / HOUR_MS) * 0.44, 6)
  })

  it('bills once when a Stop races the watchdog', async () => {
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS, lastHeartbeatAt: ago(11 * MINUTE_MS) })
    await Promise.all([stop(id), endAbandonedRecordings(), endAbandonedRecordings()])
    expect(await usageEvents(id)).toHaveLength(1)
  })

  it('bills a recording its owner moved to another Mac', async () => {
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS })
    await start('mac-2', true)
    expect(await usageEvents(id)).toHaveLength(1)
  })

  it('bills a recording whose owner was removed from the organization', async () => {
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS })
    const membership = await db.query.member.findFirst({
      columns: { id: true },
      where: (member, { eq }) => eq(member.userId, owner),
    })
    await removeUserFromOrganization({
      userId: owner,
      organizationId,
      memberId: membership?.id ?? '',
      skipBillingLogic: true,
    })
    expect(await usageOf(id)).toHaveLength(1)
  })

  it('bills as each speech session opens, and no time twice', async () => {
    const id = await start()
    await backdate(id, { recordedMs: 10 * MINUTE_MS })
    await Promise.all([openSession(id), openSession(id, { track: 'others' })])
    await silence(id, 30 * SECOND_MS)
    await openSession(id)
    await Promise.allSettled([beat(id), openSession(id), stop(id)])
    const { recordedMs } = await meetingRow(id)
    const stretches = (await usageEvents(id))
      .map(({ payload }) => payload as { fromMs: number; toMs: number })
      .sort((a, b) => a.fromMs - b.fromMs)
    expect(stretches[0]).toMatchObject({ fromMs: 0, toMs: 10 * MINUTE_MS })
    expect(stretches.slice(1).map(({ fromMs }) => fromMs)).toEqual(
      stretches.slice(0, -1).map(({ toMs }) => toMs)
    )
    expect(stretches.at(-1)?.toMs).toBe(recordedMs)
    expect(seconds(recordedMs)).toBe(630)
  })

  it('bills nothing past the longest a meeting may be', async () => {
    const id = await start()
    const lastHeartbeatAt = ago(50 * SECOND_MS)
    const longestEndsAt = lastHeartbeatAt.getTime() + 30 * SECOND_MS
    await backdate(id, { startedAt: new Date(longestEndsAt - 3 * HOUR_MS), lastHeartbeatAt })
    await stop(id)
    expect(await recordedSeconds(id)).toBe(30)
  })

  it('bills nothing for a recording with no time in it', async () => {
    const id = await start()
    await beat(id, 'paused')
    await backdate(id, { recordedMs: 0 })
    await stop(id)
    expect(await usageEvents(id)).toEqual([])
  })

  it('bills a long meeting as it goes, though its speech session never ends', async () => {
    const id = await start()
    await backdate(id, { recordedMs: 14 * MINUTE_MS, lastHeartbeatAt: ago(30 * SECOND_MS) })
    await beat(id)
    expect(await usageEvents(id)).toHaveLength(0)
    await silence(id, 40 * SECOND_MS)
    await beat(id)
    expect(await usageEvents(id)).toHaveLength(1)
    await silence(id, 30 * SECOND_MS)
    await beat(id)
    expect(await usageEvents(id)).toHaveLength(1)
    await stop(id)
    const billed = (await usageOf(id)).reduce((sum, { cost }) => sum + Number(cost), 0)
    expect(billed).toBeCloseTo((0.44 * (await recordedSeconds(id))) / 3_600, 3)
  })

  it('tells a recorder to stop once the organization runs out, though not for an outage', async () => {
    const id = await start()
    const beatAfterAStretch = async () => {
      const { billedMs } = await meetingRow(id)
      await backdate(id, { recordedMs: billedMs + 15 * MINUTE_MS })
      return sendHeartbeat(id)
    }
    limits.check.mockResolvedValue({ isExceeded: true, reason: 'usage_unavailable' })
    expect((await beatAfterAStretch()).status).toBe(200)
    limits.check.mockResolvedValue({ isExceeded: true, message: 'Out of usage' })
    expect((await sendHeartbeat(id)).status).toBe(200)
    expect((await beatAfterAStretch()).status).toBe(402)
    // The recorder may never have heard that.
    expect((await sendHeartbeat(id)).status).toBe(402)
  })

  it('records included usage at no cost', async () => {
    flags.included = true
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS })
    await stop(id)
    expect(await usageOf(id)).toEqual([
      expect.objectContaining({ category: 'fixed', cost: '0', source: 'meeting' }),
    ])
  })

  it('charges by the plan there was when it was recorded, however late it is delivered', async () => {
    flags.included = true
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS })
    await stop(id)
    flags.included = false
    expect(await usageOf(id)).toEqual([expect.objectContaining({ cost: '0' })])
  })

  it('waits rather than charge an organization whose plan could not be read', async () => {
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS })
    flags.included = null
    await stop(id)
    expect((await openSession(await start())).status).toBe(503)
    const [event] = await usageEvents(id)
    expect(await deliver(event.id, MEETING_USAGE_EVENT)).toBe('pending')
    expect(await db.select().from(usageLog).where(eq(usageLog.userId, owner))).toEqual([])
  })

  it('lets go of usage whose organization is gone', async () => {
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS })
    await stop(id)
    const [event] = await usageEvents(id)
    await removeFixtures()
    expect(await deliver(event.id, MEETING_USAGE_EVENT)).toBe('completed')
  })
})

/** A deployment that chose OpenAI, and still has ElevenLabs for apps that speak nothing else. */
function chooseOpenAI(): void {
  speech.provider = 'openai'
  speech.openAIKey = 'fixture'
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).startsWith('https://api.openai.com/')
      ? Response.json({ value: 'ek_fixture', expires_at: 0 })
      : Response.json({ token: 'single-use' })
  )
}

const BOTH = ['elevenlabs-realtime', 'openai-realtime']

describe('key terms', () => {
  const invite = (meetingId: string) =>
    db.insert(meetingAttendee).values([
      { meetingId, email: 'dana@partner.test', name: 'Dana Kim', isOrganizer: true },
      { meetingId, email: 'sam@partner.test', name: null },
    ])

  it('gives a heartbeat the names of the people invited once an event links', async () => {
    const id = await start()
    expect((await openSession(id, { track: 'others' })).status).toBe(200)
    expect((await beat(id)).keyterms).not.toContain('Dana Kim')
    await invite(id)
    expect((await beat(id)).keyterms).toContain('Dana Kim')
    expect((await meetingRow(id)).sttModel).toBe('scribe_v3_live+keyterms')
  })

  it('keeps terms from a session billed without them, until its next session', async () => {
    await db.update(user).set({ name: 'A' }).where(eq(user.id, owner))
    await db.update(organization).set({ name: 'B' }).where(eq(organization.id, organizationId))
    const id = await start()
    const { url } = await (await openSession(id, { track: 'others' })).json()
    expect(new URL(url).searchParams.getAll('keyterms')).toEqual([])
    await invite(id)
    expect((await beat(id)).keyterms).toBeUndefined()
    expect((await meetingRow(id)).sttModel).toBe('scribe_v3_live')
    const next = await (await openSession(id, { track: 'others' })).json()
    expect(new URL(next.url).searchParams.getAll('keyterms')).toEqual(['Dana Kim'])
    expect((await meetingRow(id)).sttModel).toBe('scribe_v3_live+keyterms')
  })

  it('gives none where the provider takes none', async () => {
    chooseOpenAI()
    const id = await start()
    await invite(id)
    expect((await beat(id)).keyterms).toBeUndefined()
  })
})

describe('speech sessions', () => {
  it('gives an app the chosen provider, and refuses one too old to speak it', async () => {
    chooseOpenAI()
    const id = await start()
    const current = await (await openSession(id, { protocols: [...BOTH, 'future'] })).json()
    expect(current).toEqual({
      protocol: 'openai-realtime',
      url: 'wss://api.openai.com/v1/realtime?intent=transcription',
      subprotocols: ['realtime', 'openai-insecure-api-key.ek_fixture'],
      sampleRate: 24_000,
      maxDurationMs: HOUR_MS,
    })
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    expect(url).toBe('https://api.openai.com/v1/realtime/client_secrets')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      session: {
        type: 'transcription',
        audio: { input: { format: { type: 'audio/pcm', rate: 24_000 } } },
      },
    })

    vi.mocked(fetch).mockClear()
    const old = await openSession(id, { track: 'others' })
    expect(old.status).toBe(503)
    expect(await old.json()).toMatchObject({ error: expect.stringContaining('Update the app') })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('admits and bills nothing for an app it refuses', async () => {
    const id = await start()
    await backdate(id, { recordedMs: HOUR_MS })
    chooseOpenAI()
    expect((await openSession(id)).status).toBe(503)
    expect(await usageEvents(id)).toEqual([])
    expect((await meetingRow(id)).billedMs).toBe(0)
  })

  it('lets a session that opened late not undo the model chosen after it', async () => {
    const id = await start()
    await backdate(id, { sttModel: 'gpt-4o-mini-transcribe' })
    // Admitted while the meeting was on ElevenLabs, and opened after it moved to OpenAI.
    await recordSpeechModel(id, { from: 'scribe_v3_live', to: 'gpt-4o-transcribe' })
    expect((await meetingRow(id)).sttModel).toBe('gpt-4o-mini-transcribe')
    await recordSpeechModel(id, { from: 'gpt-4o-mini-transcribe', to: 'gpt-4o-transcribe' })
    expect((await meetingRow(id)).sttModel).toBe('gpt-4o-transcribe')
  })

  it('keeps the model it had when the new provider gives no session', async () => {
    const id = await start()
    chooseOpenAI()
    vi.mocked(fetch).mockImplementation(async () => Response.json({}, { status: 500 }))
    expect((await openSession(id, { protocols: BOTH })).status).toBe(502)
    expect((await meetingRow(id)).sttModel).toBe('scribe_v3_live')
  })

  it('refuses an app that speaks none of what is configured', async () => {
    chooseOpenAI()
    speech.provider = 'aws-transcribe'
    const response = await openSession(await start(), { protocols: ['openai-realtime'] })
    expect(response.status).toBe(503)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('opens one the desktop can use as it is, long enough for most meetings', async () => {
    const id = await start()
    await backdate(id, { startedAt: ago(HOUR_MS / 2) })
    const response = await openSession(id, { track: 'others' })
    expect(response.status).toBe(200)
    const session = await response.json()
    expect(session).toMatchObject({
      protocol: 'elevenlabs-realtime',
      sampleRate: 16_000,
      maxDurationMs: 2 * HOUR_MS,
    })
    const url = new URL(session.url)
    expect(url.origin + url.pathname).toBe('wss://api.elevenlabs.io/v1/speech-to-text/realtime')
    // The owner and the organization; the title is still the automatic one, which names no one.
    expect(url.searchParams.getAll('keyterms')).toEqual([
      expect.stringMatching(/^Person /),
      'Meetings fixture',
    ])
    url.searchParams.delete('keyterms')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      model_id: 'scribe_v3_live',
      audio_format: 'pcm_16000',
      commit_strategy: 'vad',
      vad_silence_threshold_secs: '0.5',
      include_timestamps: 'true',
      multilang_mode: 'true',
      keepalive_interval_ms: '3000',
      enable_logging: 'false',
      diarize: 'true',
      infer_speaker_names: 'true',
      token: 'single-use',
    })
    const requested = new URL(String(vi.mocked(fetch).mock.calls[0][0]))
    const cap = Number(requested.searchParams.get('max_session_duration_seconds'))
    expect(cap).toBe(7_200)
  })

  it('never outlasts the meeting', async () => {
    const id = await start()
    await backdate(id, { startedAt: ago(3 * HOUR_MS - MINUTE_MS) })
    const { maxDurationMs } = await (await openSession(id)).json()
    expect(maxDurationMs).toBeLessThan(MINUTE_MS)
    const requested = new URL(String(vi.mocked(fetch).mock.calls[0][0]))
    const cap = Number(requested.searchParams.get('max_session_duration_seconds'))
    expect(cap).toBeGreaterThan(50)
    expect(cap).toBeLessThan(60)
  })

  it('separates speakers only on the track that has several', async () => {
    const { url } = await (await openSession(await start())).json()
    expect(new URL(url).searchParams.has('diarize')).toBe(false)
  })

  it.each([
    ['ended', { status: 'processing' as const, endedBy: 'owner' as const }],
    ['past three hours', { startedAt: ago(3 * HOUR_MS + 1) }],
  ])('refuses a recording that is %s', async (_name, values) => {
    const id = await start()
    await backdate(id, values)
    const response = await openSession(id)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ reason: 'stopped' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['expired', { startedAt: ago(2 * HOUR_MS) }],
    ['been withdrawn', { transcriptDeletedAt: new Date() }],
  ])('refuses a recording whose transcript has %s', async (_name, values) => {
    const id = await start()
    await db
      .update(organization)
      .set({ dataRetentionSettings: { meetingTranscriptRetentionHours: 1 } })
      .where(eq(organization.id, organizationId))
    await backdate(id, values)
    expect((await openSession(id)).status).toBe(410)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['cannot be reached', () => Promise.reject(new TypeError('fetch failed')), 502],
    ['answers without a token', async () => Response.json({}), 502],
    ['answers something else', async () => new Response('<html>'), 502],
    [
      'may not be reached from the organization',
      () => Promise.reject(new OutboundRoutingError('ROUTE_BLOCKED')),
      503,
    ],
  ])('says whose fault it is when the provider %s', async (_name, answer, status) => {
    const id = await start()
    vi.mocked(fetch).mockImplementation(answer)
    expect((await openSession(id)).status).toBe(status)
  })

  it('asks the recorder to try again while paused, or closed while its Mac was offline', async () => {
    const id = await start()
    const closed = { status: 'processing' as const, endedBy: 'watchdog' as const }
    for (const values of [{ status: 'paused' as const }, closed]) {
      await backdate(id, values)
      const response = await openSession(id)
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ reason: 'not_recording' })
    }
    await db.insert(meetingShare).values({ meetingId: id, userId: await addMember(organizationId) })
    expect(await (await openSession(id)).json()).toMatchObject({ reason: 'stopped' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses an earlier capture, and anyone else’s meeting', async () => {
    const id = await start()
    await backdate(id, { capture: 2 })
    expect(await (await openSession(id)).json()).toMatchObject({ reason: 'superseded' })
    const colleague = await addMember(organizationId)
    expect((await openSession(id, { capture: 2 }, colleague)).status).toBe(404)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses an organization out of usage, unless its meetings are included', async () => {
    const id = await start()
    limits.check.mockResolvedValue({ isExceeded: true, message: 'Out of usage' })
    const refused = await openSession(id)
    expect(refused.status).toBe(402)
    expect(await refused.json()).toMatchObject({ error: 'Out of usage' })
    expect(fetch).not.toHaveBeenCalled()

    limits.check.mockClear()
    flags.included = true
    expect((await openSession(id)).status).toBe(200)
    expect(limits.check).not.toHaveBeenCalled()
  })

  it('does not report usage it could not read as used up', async () => {
    limits.check.mockResolvedValue({ isExceeded: true, reason: 'usage_unavailable' })
    expect((await openSession(await start())).status).toBe(503)
  })

  it('limits a person across meetings, however often they move to a new one', async () => {
    const statuses: number[] = []
    for (let move = 0; move < 5; move++) {
      const id = await start(`mac-${move}`, true)
      for (let attempt = 0; attempt < 6; attempt++) statuses.push((await openSession(id)).status)
    }
    expect(statuses).toEqual([...Array(16).fill(200), ...Array(14).fill(429)])
  })

  it('limits each track alone', async () => {
    const id = await start()
    const statuses: number[] = []
    for (let attempt = 0; attempt < 13; attempt++) statuses.push((await openSession(id)).status)
    expect(statuses).toEqual([...Array(12).fill(200), 429])
    expect((await openSession(id, { track: 'others' })).status).toBe(200)
  })
})
