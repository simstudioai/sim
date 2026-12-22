/**
 * The desktop app's recorder against Sim's own recording routes and real PostgreSQL: whatever
 * happens to the network, the Mac, or the meeting, Sim ends up with what was said, in order, once.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { db } from '@sim/db'
import { account, meetingSegment, member, permissionGroup, user } from '@sim/db/schema'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { and, eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ meetings: true, usage: { isExceeded: false } }))
const requests = vi.hoisted(() => ({ headers: null as AsyncLocalStorage<Headers> | null }))
vi.hoisted(() => {
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
})
vi.mock('next/headers', () => ({
  headers: async () => requests.headers?.getStore() ?? new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => {} }),
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
/** Stopping starts a summary, which has a suite of its own. */
vi.mock('@/lib/meetings/summary/start', () => ({ startSummary: vi.fn() }))
/** ElevenLabs hands out a token; every other request goes out as it would. */
vi.hoisted(() => {
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).startsWith(
      'https://api.elevenlabs.io/v1/single-use-token/'
    )
      ? Promise.resolve(Response.json({ token: 'single-use' }))
      : realFetch(input, init)
  )
})
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  const isFeatureEnabled: typeof original.isFeatureEnabled = async (flag, context) =>
    flag === 'meetings' ? state.meetings : original.isFeatureEnabled(flag, context)
  const isFeatureKnownEnabled: typeof original.isFeatureKnownEnabled = async (flag) =>
    flag === 'meetings' && state.meetings
  return { ...original, isFeatureEnabled, isFeatureKnownEnabled }
})
vi.mock('@/lib/billing/core/attribution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/core/attribution')>()),
  checkAttributedUsageLimits: async () => state.usage,
}))

import { auth } from '@/lib/auth/auth'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { MEETING_TRANSCRIPT_MAX_BYTES } from '@/lib/meetings/constants'
import {
  addMember,
  addOrganization,
  HOUR_MS,
  meetingRow,
  MINUTE_MS,
  outboxEvents,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import {
  buildRecorder,
  Mac,
  pass,
  PASSWORD,
  removeMacs,
  removeRecorder,
  type Route,
  type RouteHandler,
  startClock,
} from '@/lib/meetings/recorder.test-helpers'
import { MEETING_SUMMARY_EVENT } from '@/lib/meetings/summary/event'
import { GET as authRoute } from '@/app/api/auth/[...all]/route'
import { POST as heartbeatRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/heartbeat/route'
import { POST as resumeRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/resume/route'
import { DELETE } from '@/app/api/organizations/[id]/meetings/[meetingId]/route'
import { POST as segmentsRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/segments/route'
import { POST as speechRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/speech-session/route'
import { POST as stopRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/stop/route'
import { GET as policyRoute } from '@/app/api/organizations/[id]/meetings/recording-policy/route'
import { POST as startRoute } from '@/app/api/organizations/[id]/meetings/route'

const SECOND_MS = 1_000
const MEETINGS = '^/api/organizations/(?<id>[^/]+)/meetings'
const ONE = `${MEETINGS}/(?<meetingId>[^/]+)`
const route = (method: string, path: string, handler: unknown): Route => ({
  method,
  path: new RegExp(`${path}$`),
  handler: handler as RouteHandler,
})
const ROUTES = [
  route('GET', '^/api/auth/(?<all>.+)', authRoute),
  route('POST', MEETINGS, startRoute),
  route('GET', `${MEETINGS}/recording-policy`, policyRoute),
  route('POST', `${ONE}/segments`, segmentsRoute),
  route('POST', `${ONE}/heartbeat`, heartbeatRoute),
  route('POST', `${ONE}/speech-session`, speechRoute),
  route('POST', `${ONE}/stop`, stopRoute),
  route('POST', `${ONE}/resume`, resumeRoute),
]

requests.headers = new AsyncLocalStorage()
const within = (headers: Headers, run: () => Promise<Response>) =>
  requests.headers?.run(headers, run) ?? run()

let passwordHash: string
let organizationId: string
let admin: string
let person: string
let cookie: string

async function addPassword(userId: string): Promise<void> {
  const now = new Date()
  await db.insert(account).values({
    ...{ id: generateId(), accountId: userId, userId, providerId: 'credential' },
    ...{ password: passwordHash, createdAt: now, updatedAt: now },
  })
}

async function signIn(userId: string): Promise<string> {
  const [{ email }] = await db.select().from(user).where(eq(user.id, userId))
  const response = await auth.handler(
    new Request('http://localhost:3000/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify({ email, password: PASSWORD }),
    })
  )
  expect(response.status).toBe(200)
  return response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
}

const startMac = (clockOffMs = 0) =>
  Mac.start({ routes: ROUTES, organizationId, cookie, within, clockOffMs })

/** A Mac recording a meeting, and the meeting's id. */
async function startRecording(clockOffMs = 0): Promise<{ mac: Mac; id: string }> {
  const mac = await startMac(clockOffMs)
  expect(await mac.record()).toEqual({ ok: true })
  const recording = await mac.recording()
  if (!recording) throw new Error('Nothing is being recorded')
  return { mac, id: recording.meetingId }
}

async function transcript(meetingId: string) {
  return db
    .select()
    .from(meetingSegment)
    .where(eq(meetingSegment.meetingId, meetingId))
    .orderBy(meetingSegment.seq)
}

/** What Sim has is what was said: all of it, once, in order, when and by whom. */
async function expectAllOf(meetingId: string, spoken: Mac['spoken']): Promise<void> {
  const lines = await transcript(meetingId)
  expect(
    lines.map(({ text, track, kind, startMs, endMs, speakerLabel }) => ({
      ...{ text, track, kind, startMs, endMs },
      speaker: speakerLabel,
    }))
  ).toEqual(spoken)
  expect(lines.map(({ seq }) => seq)).toEqual(spoken.map((_, i) => i))
}

const summaries = async (meetingId: string) =>
  (await outboxEvents(MEETING_SUMMARY_EVENT, 'meetingId', meetingId)).map(
    ({ payload }) => (payload as { capture: number }).capture
  )

/** Says something every ten seconds for a while. */
async function talk(mac: Mac, ms: number, about: string): Promise<void> {
  for (let said = 0; said < ms; said += 10 * SECOND_MS) {
    await mac.say(`${about} ${said / SECOND_MS}`)
    await pass(10 * SECOND_MS)
  }
}

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD)
  buildRecorder()
}, 90_000)

beforeEach(async () => {
  state.meetings = true
  state.usage = { isExceeded: false }
  organizationId = await addOrganization()
  admin = await addMember(organizationId, 'owner')
  person = await addMember(organizationId)
  await db.insert(permissionGroup).values({
    ...{ id: generateId(), organizationId, name: 'Everyone', createdBy: admin },
    ...{ isDefault: true, config: {} },
  })
  await addPassword(person)
  cookie = await signIn(person)
  startClock()
})

afterEach(async () => {
  await removeMacs()
  await removeFixtures()
})

afterAll(removeRecorder)

describe('an ordinary meeting', () => {
  it('is all there, through a pause, a stop and a resume', async () => {
    const { mac, id } = await startRecording()
    await mac.say('Hello')
    await mac.say('Hi, can you hear me?', {
      track: 'others',
      speaker: { name: 'speaker_0', is: 'Speaker 1' },
    })
    await pass(10 * SECOND_MS)
    await mac.say('Me too', { track: 'others', speaker: { name: 'speaker_1', is: 'Speaker 2' } })
    await mac.pause()
    await pass(2 * MINUTE_MS)
    expect((await meetingRow(id)).status).toBe('paused')

    expect(await mac.resume()).toEqual({ ok: true })
    await pass(5 * SECOND_MS)
    expect((await meetingRow(id)).status).toBe('recording')
    await mac.say('Where were we?')
    await mac.stop()
    await pass(5 * SECOND_MS)
    expect(await meetingRow(id)).toMatchObject({ status: 'processing', endedBy: 'owner' })
    expect(await summaries(id)).toEqual([1])

    expect(await mac.resume()).toEqual({ ok: true })
    await mac.say('One more thing', {
      track: 'others',
      speaker: { name: 'speaker_0', is: 'Speaker 1' },
    })
    await pass(10 * SECOND_MS)
    await mac.stop()
    await pass(5 * SECOND_MS)
    expect(await meetingRow(id)).toMatchObject({ capture: 2, endedBy: 'owner' })
    expect(await summaries(id)).toEqual([2])
    expect((await mac.recording())?.phase).toBe('stopped')
    // Another capture, so the same name from speech-to-text is someone else as far as it knows.
    const spoken = mac.spoken.map((line, i) => (i === 4 ? { ...line, speaker: 'Speaker 3' } : line))
    await expectAllOf(id, spoken)
    expect((await transcript(id)).map(({ capture }) => capture)).toEqual([1, 1, 1, 1, 2])
  })
})

it('names one person once, though it took them for two in what is already stored', async () => {
  const { mac, id } = await startRecording()
  await mac.say('Hi', { track: 'others', speaker: { name: 'a', is: 'Speaker 1' } })
  await mac.say('Hi again', { track: 'others', speaker: { name: 'b', is: 'Speaker 2' } })
  await pass(10 * SECOND_MS)
  await expectAllOf(id, mac.spoken)
  await mac.merge('others', 'a', 'b')
  await pass(10 * SECOND_MS)
  await expectAllOf(
    id,
    mac.spoken.map((line) => ({ ...line, speaker: 'Speaker 2' }))
  )
})

describe('the network', () => {
  it('can be gone for nine minutes, and nothing is', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, MINUTE_MS, 'before')
    mac.fate = () => 'never_arrives'
    await talk(mac, 9 * MINUTE_MS, 'during')
    expect(await mac.recording()).toMatchObject({ phase: 'recording', connection: 'reconnecting' })
    mac.fate = () => 'passes'
    await talk(mac, 2 * MINUTE_MS, 'after')
    await mac.stop()
    await pass(10 * SECOND_MS)
    expect(await meetingRow(id)).toMatchObject({ endedBy: 'owner', capture: 1 })
    await expectAllOf(id, mac.spoken)
  }, 60_000)

  it('can be gone until Sim gives the meeting up, which then goes on as one', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, MINUTE_MS, 'before')
    mac.fate = () => 'never_arrives'
    await talk(mac, 13 * MINUTE_MS, 'during')
    expect(await meetingRow(id)).toMatchObject({ status: 'processing', endedBy: 'watchdog' })
    mac.fate = () => 'passes'
    await talk(mac, 2 * MINUTE_MS, 'after')
    expect(await meetingRow(id)).toMatchObject({ status: 'recording', endedBy: null })
    expect(await mac.openSpeechSession('me')).toHaveProperty('url')
    await mac.stop()
    await pass(10 * SECOND_MS)
    expect((await meetingRow(id)).endedBy).toBe('owner')
    await expectAllOf(id, mac.spoken)
  }, 60_000)

  it.each(['meetings', 'segments', 'heartbeat', 'stop', 'resume'])(
    'can lose the answers to %s, and nothing is done twice',
    async (lost) => {
      const mac = await startMac()
      let losing = 2
      mac.fate = (action) => (action === lost && losing-- > 0 ? 'loses_its_answer' : 'passes')
      const starting = mac.record()
      await pass(10 * SECOND_MS)
      expect(await starting).toEqual({ ok: true })
      const id = (await mac.recording())?.meetingId ?? ''
      await mac.say('First', { track: 'others', speaker: { name: 'a', is: 'Speaker 1' } })
      await pass(MINUTE_MS)
      await mac.say('Second')
      await mac.stop()
      await pass(MINUTE_MS)
      expect((await meetingRow(id)).endedBy).toBe('owner')
      for (let tries = 0; tries < 3; tries += 1) {
        if ((await mac.resume()).ok) break
      }
      await mac.say('Third')
      await pass(10 * SECOND_MS)
      await mac.stop()
      await pass(MINUTE_MS)
      expect(await meetingRow(id)).toMatchObject({ capture: 2, endedBy: 'owner' })
      await expectAllOf(id, mac.spoken)
      expect(await summaries(id)).toEqual([2])
    }
  )
})

describe('the Mac', () => {
  it.each([
    ['before Sim had what it sent', false],
    ['before it heard that Sim had it', true],
  ])('can die %s, and the rest follows when it is back', async (_when, arrives) => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'stored')
    await mac.say('On its way')
    await mac.say('Right behind it')
    const dies = new Promise<void>((resolve) => {
      const die = () => void mac.kill().then(resolve)
      if (arrives) mac.beforeAnswer = (action) => action === 'segments' && die()
      mac.fate = (action) => {
        if (action !== 'segments' || arrives) return 'passes'
        die()
        return 'never_arrives'
      }
    })
    await Promise.all([dies, pass(5 * SECOND_MS).catch(() => {})])
    mac.beforeAnswer = null
    mac.fate = () => 'passes'
    await pass(MINUTE_MS)

    await mac.launch()
    await pass(10 * SECOND_MS)
    expect((await meetingRow(id)).endedBy).toBe('owner')
    await expectAllOf(id, mac.spoken)
    expect(await summaries(id)).toEqual([1])

    expect(await mac.recording()).toMatchObject({
      phase: 'stopped',
      resumableUntil: expect.anything(),
    })
    expect(await mac.resume()).toEqual({ ok: true })
    await mac.say('Back again')
    await pass(10 * SECOND_MS)
    await mac.stop()
    await pass(10 * SECOND_MS)
    await expectAllOf(id, mac.spoken)
  })

  it('can come back after Sim gave the meeting up, and have been offline all along', async () => {
    const { mac, id } = await startRecording()
    await mac.say('Heard')
    await pass(10 * SECOND_MS)
    mac.fate = () => 'never_arrives'
    await talk(mac, MINUTE_MS, 'unsent')
    await mac.kill()
    await pass(2 * HOUR_MS)
    expect((await meetingRow(id)).endedBy).toBe('watchdog')
    mac.fate = () => 'passes'
    await mac.launch()
    await pass(10 * SECOND_MS)
    expect((await meetingRow(id)).endedBy).toBe('owner')
    await expectAllOf(id, mac.spoken)
  }, 60_000)

  it.each([HOUR_MS, -HOUR_MS])('can have the wrong time, by %d ms', async (clockOffMs) => {
    const { mac, id } = await startRecording(clockOffMs)
    await talk(mac, MINUTE_MS, 'one')
    mac.fate = () => 'never_arrives'
    await talk(mac, MINUTE_MS, 'two')
    await mac.kill()
    mac.fate = () => 'passes'
    await pass(MINUTE_MS)
    await mac.launch()
    await pass(10 * SECOND_MS)
    expect(await mac.resume()).toEqual({ ok: true })
    await talk(mac, MINUTE_MS, 'three')
    await mac.stop()
    await pass(10 * SECOND_MS)
    const { startedAt, endedAt, endedBy } = await meetingRow(id)
    expect(endedBy).toBe('owner')
    await expectAllOf(id, mac.spoken)
    // Lines are placed within the meeting, whatever the Mac's clock says.
    const lastMs = mac.spoken.at(-1)?.endMs ?? 0
    expect(startedAt.getTime() + lastMs).toBeLessThanOrEqual((endedAt?.getTime() ?? 0) + 30_000)
    expect(lastMs).toBeGreaterThan(4 * MINUTE_MS)
  })

  it('can be taken over by another, keeping what it heard until then', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'sent')
    mac.fate = () => 'never_arrives'
    await talk(mac, 30 * SECOND_MS, 'unsent')
    const before = [...mac.spoken]

    const other = await startMac()
    expect(await other.record()).toMatchObject({
      ok: false,
      reason: 'recording_elsewhere',
      activeMeeting: { id, onThisDevice: false },
    })
    expect(await other.record(true)).toEqual({ ok: true })
    const otherId = (await other.recording())?.meetingId ?? ''
    await pass(10 * SECOND_MS)
    await mac.say('To nobody')
    await other.say('To the other Mac')
    mac.fate = () => 'passes'
    await pass(MINUTE_MS)

    expect(await mac.recording()).toMatchObject({
      phase: 'stopped',
      notice: 'stopped_elsewhere',
      unsentLines: 0,
    })
    expect(await mac.isListening()).toBe(false)
    expect((await meetingRow(id)).endedBy).toBe('takeover')
    await other.stop()
    await pass(10 * SECOND_MS)
    await expectAllOf(id, before)
    await expectAllOf(otherId, other.spoken)
  })
})

describe('losing the right to record', () => {
  const withhold = (disableMeetingRecording: boolean) =>
    db
      .update(permissionGroup)
      .set({ config: { disableMeetingRecording } })
      .where(eq(permissionGroup.organizationId, organizationId))

  it('stops when the organization turns recording off, and what Sim has is summarized', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'allowed')
    const before = [...mac.spoken]
    await withhold(true)
    await mac.say('Not allowed')
    await pass(35 * SECOND_MS)
    expect(await mac.recording()).toMatchObject({
      phase: 'stopped',
      notice: 'access_removed',
      unsentLines: 0,
      resumableUntil: null,
    })
    expect(await mac.isListening()).toBe(false)
    expect((await meetingRow(id)).endedBy).toBe('owner')
    expect(await summaries(id)).toEqual([1])
    await expectAllOf(id, before)
  })

  it('waits out meeting notes being off, and loses nothing', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'on')
    state.meetings = false
    await talk(mac, 5 * MINUTE_MS, 'off')
    expect(await mac.recording()).toMatchObject({ phase: 'recording', connection: 'reconnecting' })
    expect(await mac.openSpeechSession('me')).not.toHaveProperty('url')
    state.meetings = true
    await talk(mac, MINUTE_MS, 'on again')
    await mac.stop()
    await pass(10 * SECOND_MS)
    await expectAllOf(id, mac.spoken)
  })

  it('stops, and ends the meeting, with meeting notes off', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'on')
    state.meetings = false
    await mac.stop()
    await pass(10 * SECOND_MS)
    expect((await meetingRow(id)).endedBy).toBe('owner')
    await expectAllOf(id, mac.spoken)
  })

  it('stops for someone removed from the organization, and sends nothing more', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'member')
    const before = [...mac.spoken]
    const [{ id: memberId }] = await db
      .select()
      .from(member)
      .where(and(eq(member.userId, person), eq(member.organizationId, organizationId)))
    await removeUserFromOrganization({ userId: person, organizationId, memberId })
    await mac.say('Not a member')
    await pass(35 * SECOND_MS)
    expect((await mac.recording())?.phase).toBe('stopped')
    expect(await mac.isListening()).toBe(false)
    expect((await meetingRow(id)).endedBy).toBe('access_lost')

    // Not even once they are back, though not in the organization.
    await mac.kill()
    await mac.launch(await signIn(person))
    await pass(MINUTE_MS)
    await expectAllOf(id, before)
    mac.seen.length = 0
    await mac.kill()
    await mac.launch(await signIn(person))
    await pass(MINUTE_MS)
    expect(mac.seen.filter(({ action }) => action === 'segments')).toEqual([])
  })

  it.each([
    ['keeps what it has not sent for the same person', false],
    ['deletes what it has not sent when someone else signs in', true],
  ])('stops when the session ends, and %s', async (_then, someoneElse) => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'signed in')
    const before = [...mac.spoken]
    await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-out', {
        method: 'POST',
        headers: { cookie, origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: '{}',
      })
    )
    await mac.say('Signed out')
    await pass(35 * SECOND_MS)
    expect(await mac.recording()).toMatchObject({ phase: 'stopped', notice: 'signed_out' })
    expect(await mac.isListening()).toBe(false)
    await expectAllOf(id, before)

    if (someoneElse) {
      const colleague = await addMember(organizationId)
      await addPassword(colleague)
      await mac.kill()
      await mac.launch(await signIn(colleague))
      await pass(MINUTE_MS)
      expect(await mac.recording()).toBeNull()
    }
    await mac.kill()
    await mac.launch(await signIn(person))
    await pass(MINUTE_MS)
    await expectAllOf(id, someoneElse ? before : mac.spoken)
  })

  it('keeps everything, and stops, when the organization is out of usage', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'paid for')
    await mac.say('Last')
    state.usage = { isExceeded: true }
    expect(await mac.openSpeechSession('others')).not.toHaveProperty('url')
    await pass(10 * SECOND_MS)
    expect(await mac.recording()).toMatchObject({ phase: 'stopped', notice: 'out_of_usage' })
    expect((await meetingRow(id)).endedBy).toBe('owner')
    await expectAllOf(id, mac.spoken)
  })
})

describe('a meeting deleted from the web', () => {
  const remove = (meetingId: string) =>
    within(new Headers({ cookie }), () =>
      DELETE(
        new NextRequest(
          `http://localhost:3000/api/organizations/${organizationId}/meetings/${meetingId}`,
          { method: 'DELETE', headers: { cookie } }
        ),
        { params: Promise.resolve({ id: organizationId, meetingId }) }
      )
    )

  it('cannot be while it is being recorded', async () => {
    const { mac, id } = await startRecording()
    await mac.say('Still here')
    expect((await remove(id)).status).toBe(409)
    await pass(10 * SECOND_MS)
    await mac.stop()
    await pass(10 * SECOND_MS)
    await expectAllOf(id, mac.spoken)
  })

  it('is let go of by a Mac that was away meanwhile', async () => {
    const { mac, id } = await startRecording()
    await talk(mac, 30 * SECOND_MS, 'stored')
    mac.fate = () => 'never_arrives'
    await talk(mac, 12 * MINUTE_MS, 'unsent')
    expect((await remove(id)).status).toBe(200)
    mac.fate = () => 'passes'
    await pass(MINUTE_MS)
    expect(await mac.recording()).toMatchObject({
      phase: 'stopped',
      notice: 'deleted',
      unsentLines: 0,
    })
    expect(await mac.isListening()).toBe(false)
    expect(await transcript(id)).toHaveLength(3)
  }, 60_000)
})

describe('limits', () => {
  it('is never refused in a long call, and ends after three hours', async () => {
    const { mac, id } = await startRecording()
    const sessions: unknown[] = []
    const open = async () => {
      for (const track of ['me', 'others'] as const)
        sessions.push(await mac.openSpeechSession(track))
    }
    await open()
    for (let minute = 1; minute < 180; minute += 1) {
      await mac.say(`minute ${minute}`)
      await mac.say(`reply ${minute}`, { track: 'others' })
      await pass(MINUTE_MS)
      // Each session is renewed every eleven minutes.
      if (minute % 11 === 0) await open()
      // Five pauses, and five drops of the connection.
      if (minute % 30 === 5) {
        await mac.pause()
        await pass(MINUTE_MS)
        await mac.resume()
        await open()
      }
      if (minute % 30 === 20) await open()
      if ((await mac.recording())?.phase !== 'recording') break
    }
    await pass(5 * MINUTE_MS)
    expect(await mac.recording()).toMatchObject({ phase: 'stopped', notice: 'time_limit' })
    expect(await mac.isListening()).toBe(false)
    expect(sessions.length).toBeGreaterThan(50)
    expect(sessions.filter((session) => !(session as { url?: string }).url)).toEqual([])
    expect(mac.seen.filter(({ status }) => status !== 200)).toEqual([])
    const { startedAt, endedAt, endedBy } = await meetingRow(id)
    expect(endedBy).toBe('owner')
    expect((endedAt?.getTime() ?? 0) - startedAt.getTime()).toBeLessThanOrEqual(
      3 * HOUR_MS + MINUTE_MS
    )
    await expectAllOf(id, mac.spoken)
  }, 240_000)

  it('says how long to wait for more speech-to-text than that', async () => {
    const { mac } = await startRecording()
    let refused: { retryAfterMs?: number | null } | null = null
    for (let i = 0; i < 20 && !refused; i += 1) {
      const session = await mac.openSpeechSession('me')
      if (!session.url) refused = session
    }
    expect(refused?.retryAfterMs).toBeGreaterThan(30_000)
    await pass(refused?.retryAfterMs ?? 0)
    expect(await mac.openSpeechSession('me')).toHaveProperty('url')
  })

  it('takes every line of a transcript that has grown full, and keeps what fitted', async () => {
    const { mac, id } = await startRecording()
    const text = 'x'.repeat(3_900)
    const count = Math.ceil(MEETING_TRANSCRIPT_MAX_BYTES / text.length) + 5
    for (let i = 0; i < count; i += 1) await mac.say(`${i} ${text}`.slice(0, 3_900))
    await pass(MINUTE_MS)
    expect(await mac.recording()).toMatchObject({ phase: 'recording', unsentLines: 0 })
    await mac.say('One too many')
    await mac.stop()
    await pass(10 * SECOND_MS)
    const row = await meetingRow(id)
    expect(row.endedBy).toBe('owner')
    expect(row.transcriptFullAtMs).not.toBeNull()
    const kept = await transcript(id)
    expect(kept.length).toBeLessThan(count)
    await expectAllOf(id, mac.spoken.slice(0, kept.length))
  }, 60_000)
})
