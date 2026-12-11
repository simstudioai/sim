import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { DesktopMeetingRecording, DesktopMeetingTranscriptEvent } from '@sim/desktop-bridge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { createMeetingClient, type TranscriptLine } from '@/main/meetings/client'
import { createMeetingOutbox, type MeetingOutbox } from '@/main/meetings/outbox'
import { MeetingRecorder } from '@/main/meetings/recorder'
import type { HeardLine } from '@/shared/meeting-capture'

const ORG = 'org-1'
const SECOND = 1_000
const MINUTE = 60 * SECOND

interface SimMeeting {
  id: string
  capture: number
  status: 'recording' | 'paused' | 'processing'
  endedBy: 'owner' | 'watchdog' | 'takeover' | null
  endedAt: number | null
  startedAt: number
  lines: Map<number, TranscriptLine>
  speakers: Map<number, string>
}

interface RequestBody {
  id: string
  takeover: boolean
  lines: TranscriptLine[]
  speakers?: { seq: number; label: string }[]
  capture: number
  status: 'recording' | 'paused'
}

type Fault = 'offline' | 'reply_lost' | 'error_page' | { status: number; body: unknown }

/** Sim's side of the recorder routes, keeping the rules `lib/meetings/recording.ts` keeps. */
class FakeSim {
  meetings = new Map<string, SimMeeting>()
  requests: { action: string }[] = []
  /** Consulted before each request; a fault answers in Sim's place. */
  fault: (action: string) => Fault | null = () => null
  /** Heartbeats take effect only after it. */
  delayHeartbeat: Promise<void> | null = null
  reused = 0

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const [, id = '', action = 'start'] =
      /\/meetings(?:\/([^/]+)\/([^/]+))?$/.exec(new URL(url).pathname) ?? []
    const body: RequestBody = JSON.parse(String(init.body))
    const fault = this.fault(action)
    if (fault === 'offline') throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
    if (fault === 'error_page') return new Response('<h1>Forbidden</h1>', { status: 403 })
    if (fault && fault !== 'reply_lost') return Response.json(fault.body, { status: fault.status })
    this.requests.push({ action })
    if (action === 'heartbeat') await this.delayHeartbeat
    const [status, answer] = this.answer(action, id, body)
    if (fault === 'reply_lost') throw new TypeError('net::ERR_CONNECTION_RESET')
    return Response.json(answer, { status })
  }

  count(action: string): number {
    return this.requests.filter((request) => request.action === action).length
  }

  only(): SimMeeting {
    return [...this.meetings.values()][0]
  }

  texts(): string[] {
    return [...this.only().lines.values()]
      .sort((a, b) => a.seq - b.seq)
      .map(({ kind, text }) => (kind === 'gap' ? '[gap]' : text))
  }

  end(meeting: SimMeeting, endedBy: NonNullable<SimMeeting['endedBy']>): void {
    Object.assign(meeting, { status: 'processing', endedBy, endedAt: Date.now() })
  }

  private answer(action: string, id: string, body: RequestBody): [number, unknown] {
    const conflict = (reason: string, more = {}): [number, unknown] => [
      409,
      { error: reason, reason, ...more },
    ]
    const ok = (meeting: SimMeeting): [number, unknown] => [
      200,
      {
        meeting: {
          id: meeting.id,
          title: 'Standup',
          status: meeting.status,
          capture: meeting.capture,
          startedAt: new Date(meeting.startedAt).toISOString(),
          endedAt: null,
        },
      },
    ]
    const isActive = (meeting: SimMeeting) => meeting.status !== 'processing'

    if (action === 'start') {
      const known = this.meetings.get(body.id)
      if (known) return ok(known)
      const active = [...this.meetings.values()].find(isActive)
      if (active && !body.takeover) {
        return conflict('recording_elsewhere', {
          activeMeeting: {
            id: active.id,
            title: 'Standup',
            startedAt: new Date(active.startedAt).toISOString(),
            onThisDevice: true,
          },
        })
      }
      if (active) this.end(active, 'takeover')
      const meeting: SimMeeting = {
        id: body.id,
        capture: 1,
        status: 'recording',
        endedBy: null,
        endedAt: null,
        startedAt: Date.now(),
        lines: new Map(),
        speakers: new Map(),
      }
      this.meetings.set(meeting.id, meeting)
      return ok(meeting)
    }

    const meeting = this.meetings.get(id)
    if (!meeting) return [404, { error: 'Meeting not found' }]
    const over = () => conflict(meeting.endedBy === 'takeover' ? 'stopped_elsewhere' : 'stopped')
    switch (action) {
      case 'segments': {
        const taken = body.lines.filter(
          (line) =>
            isActive(meeting) ||
            meeting.endedBy === 'watchdog' ||
            (meeting.endedBy === 'takeover' &&
              meeting.startedAt + line.startMs <= (meeting.endedAt ?? 0))
        )
        if (!isActive(meeting) && meeting.endedBy === 'owner') return over()
        if (body.lines.length > 0 && taken.length === 0) return over()
        for (const { seq, label } of body.speakers ?? []) {
          // Sim can only label a line it has, so a label sent too soon would be lost.
          if (meeting.lines.has(seq)) meeting.speakers.set(seq, label)
        }
        const accepted: number[] = []
        const reused: number[] = []
        for (const line of taken) {
          const held = meeting.lines.get(line.seq)
          if (held && !isDeepStrictEqual(held, line)) {
            reused.push(line.seq)
            this.reused += 1
          } else {
            meeting.lines.set(line.seq, line)
            accepted.push(line.seq)
          }
        }
        return [200, { accepted, reused }]
      }
      case 'heartbeat':
        if (body.capture !== meeting.capture) {
          return isActive(meeting) ? conflict('superseded') : over()
        }
        if (!isActive(meeting) && meeting.endedBy !== 'watchdog') return over()
        Object.assign(meeting, { status: body.status, endedBy: null, endedAt: null })
        return ok(meeting)
      case 'stop':
        if (body.capture === meeting.capture) {
          if (isActive(meeting)) this.end(meeting, 'owner')
          else if (meeting.endedBy === 'watchdog') meeting.endedBy = 'owner'
        }
        return ok(meeting)
      case 'resume':
        if (isActive(meeting) && body.capture === meeting.capture) return ok(meeting)
        if (body.capture !== meeting.capture + 1 || meeting.endedBy === 'takeover') {
          return conflict('not_resumable')
        }
        Object.assign(meeting, {
          status: 'recording',
          capture: body.capture,
          endedBy: null,
          endedAt: null,
        })
        return ok(meeting)
      case 'speech-session':
        if (meeting.status !== 'recording' || body.capture !== meeting.capture) {
          return conflict(
            isActive(meeting) || meeting.endedBy === 'watchdog' ? 'not_recording' : 'stopped'
          )
        }
        return [
          200,
          {
            protocol: 'elevenlabs-realtime',
            url: 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?token=t',
            sampleRate: 16_000,
          },
        ]
    }
    return [404, { error: 'Not found' }]
  }
}

let sim: FakeSim
let filePath: string
let signedOut: boolean
let outbox: MeetingOutbox
let recorder: MeetingRecorder
let capture: ReturnType<typeof fakeCapture>
let state: DesktopMeetingRecording | null
let transcript: DesktopMeetingTranscriptEvent[]

function fakeCapture() {
  return {
    start: vi.fn(),
    sync: vi.fn(),
    flush: vi.fn(async () => {}),
    halt: vi.fn(async () => {}),
    abort: vi.fn(),
    retry: vi.fn(),
  }
}

/** The app as it is after a launch, with whatever the last run left on disk. */
async function launch(): Promise<void> {
  outbox = createMeetingOutbox(filePath)
  await outbox.load()
  capture = fakeCapture()
  recorder = new MeetingRecorder({
    client: createMeetingClient({ origin: () => 'https://sim.test', fetch: sim.fetch }),
    outbox,
    capture,
    deviceId: 'device-1',
    isSignedOut: async () => signedOut,
    onState: (next) => {
      state = next
    },
    onTranscript: (event) => transcript.push(event),
  })
  recorder.restore()
  await settle()
}

/** The process dies: nothing more happens, and only what reached the disk is left. */
async function crash(): Promise<void> {
  await outbox.saved()
  recorder.dispose()
}

/** Lets requests and file writes already under way finish, without moving the clock. */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await outbox.saved()
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function advance(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= SECOND) {
    vi.advanceTimersByTime(Math.min(left, SECOND))
    await settle()
  }
}

/** The unsent lines on disk; the mocked keychain leaves them readable. */
function textsOnDisk(): string[] {
  if (!existsSync(filePath)) return []
  const { ciphertext } = JSON.parse(readFileSync(filePath, 'utf8'))
  const { meetings } = JSON.parse(Buffer.from(ciphertext, 'base64').toString('utf8'))
  return meetings.flatMap((meeting: { lines: TranscriptLine[] }) =>
    meeting.lines.map(({ text }) => text)
  )
}

function say(text: string, line: Partial<HeardLine> = {}): void {
  recorder.heard({
    type: 'line',
    line: { track: 'me', kind: 'speech', text, startMs: 0, endMs: 1, ...line },
  })
}

async function startRecording(input = {}): Promise<void> {
  const started = recorder.start({ organizationId: ORG, ...input })
  await settle()
  expect(await started).toEqual({ ok: true })
}

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  })
  sim = new FakeSim()
  signedOut = false
  state = null
  transcript = []
  filePath = join(await mkdtemp(join(tmpdir(), 'sim-meetings-')), 'outbox.json')
  await launch()
})

afterEach(() => {
  recorder.dispose()
  vi.useRealTimers()
})

describe('uploading', () => {
  it('sends Stop only after every line is stored, however long that takes', async () => {
    await startRecording()
    say('one')
    await advance(3 * SECOND)
    sim.fault = () => 'offline'
    say('two')
    void recorder.stop()
    await advance(2 * MINUTE)
    expect(state).toMatchObject({ phase: 'saving', unsentLines: 1, connection: 'reconnecting' })

    sim.fault = (action) => (action === 'segments' ? 'reply_lost' : null)
    await advance(MINUTE)
    expect(sim.count('stop')).toBe(0)

    sim.fault = () => null
    await advance(MINUTE)
    expect(sim.texts()).toEqual(['one', 'two'])
    expect(sim.only().endedBy).toBe('owner')
    expect(state).toMatchObject({ phase: 'stopped', unsentLines: 0 })
  })

  it('stores a line once when Sim kept it but the answer was lost', async () => {
    await startRecording()
    sim.fault = (action) => (action === 'segments' ? 'reply_lost' : null)
    say('once')
    await advance(3 * SECOND)
    sim.fault = () => null
    await advance(10 * SECOND)
    expect(sim.texts()).toEqual(['once'])
    expect(outbox.meetings()[0].lines).toEqual([])
  })

  it('sends a line again under a new number when Sim holds another under its own', async () => {
    await startRecording()
    const stale = { seq: 0, capture: 1, kind: 'speech', track: 'me', text: 'old' } as const
    sim.only().lines.set(0, { ...stale, startMs: 0, endMs: 1 })
    say('new')
    say('newer')
    await advance(5 * SECOND)
    expect(sim.texts()).toEqual(['old', 'newer', 'new'])
  })

  it('keeps the last line, heard as the recording is stopped', async () => {
    await startRecording()
    capture.halt.mockImplementation(async () => say('goodbye'))
    await recorder.stop()
    await settle()
    expect(sim.texts()).toEqual(['goodbye'])
    expect(sim.only().endedBy).toBe('owner')
  })

  it('does not end a recording because of a proxy error page', async () => {
    await startRecording()
    say('kept')
    sim.fault = () => 'error_page'
    await advance(MINUTE)
    expect(state).toMatchObject({ phase: 'recording', connection: 'reconnecting' })
    sim.fault = () => null
    await advance(MINUTE)
    expect(sim.texts()).toEqual(['kept'])
  })
})

describe('after a crash', () => {
  it('sends what was left, with Stop last, and never uses a number twice', async () => {
    await startRecording()
    say('before')
    await advance(3 * SECOND)
    sim.fault = (action) => (action === 'segments' ? 'reply_lost' : null)
    say('stored, unanswered')
    await advance(3 * SECOND)
    sim.fault = () => 'offline'
    say('never sent')
    await crash()

    sim.fault = () => null
    await launch()
    expect(sim.texts()).toEqual(['before', 'stored, unanswered', 'never sent'])
    expect(sim.only().endedBy).toBe('owner')

    expect(state).toMatchObject({ phase: 'stopped', resumableUntil: expect.any(String) })
    const resumed = recorder.resume()
    await settle()
    expect(await resumed).toEqual({ ok: true })
    say('after')
    await advance(3 * SECOND)
    expect(sim.texts()).toEqual(['before', 'stored, unanswered', 'never sent', 'after'])
    expect(sim.only().lines.get(3)?.capture).toBe(2)
    expect(sim.reused).toBe(0)
  })

  it('has a line on disk before Sim sees its number', async () => {
    await startRecording()
    let onDisk: string[] = []
    sim.fault = (action) => {
      if (action === 'segments') onDisk = textsOnDisk()
      return null
    }
    say('durable')
    vi.advanceTimersByTime(2 * SECOND)
    await settle()
    expect(sim.count('segments')).toBe(1)
    expect(onDisk).toEqual(['durable'])
  })

  it('lets a new recording start while the crashed one is still unsent', async () => {
    await startRecording()
    say('first meeting')
    await settle()
    await crash()
    sim.fault = (action) => (action === 'segments' ? { status: 500, body: { error: 'x' } } : null)
    await launch()

    await startRecording()
    sim.fault = () => null
    await advance(MINUTE)
    expect(sim.texts()).toEqual(['first meeting'])
    expect([...sim.meetings.values()].map(({ status }) => status)).toEqual([
      'processing',
      'recording',
    ])
  })

  it('drops lines nobody collected for a week', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    say('old news')
    await settle()
    await crash()
    vi.setSystemTime(Date.now() + 7 * 24 * 60 * MINUTE)
    await launch()
    sim.fault = () => null
    await advance(MINUTE)
    expect(sim.texts()).toEqual([])
    expect(sim.only().endedBy).toBe('owner')
  })
})

describe('when Sim refuses', () => {
  it.each([
    ['a deletion', 410, { error: 'gone' }, 'deleted', 0],
    ['losing the meeting', 404, { error: 'Meeting not found' }, 'deleted', 0],
    ['losing permission to record', 403, { error: 'off' }, 'access_removed', 1],
  ])('stops at once on %s, deleting what is unsent', async (_name, status, body, notice, stops) => {
    await startRecording()
    sim.fault = (action) => (action === 'segments' ? 'offline' : null)
    say('unsent')
    await advance(3 * SECOND)
    expect(textsOnDisk()).toEqual(['unsent'])
    sim.fault = (action) => (action === 'heartbeat' ? { status, body } : null)
    await advance(30 * SECOND)
    expect(capture.abort).toHaveBeenCalled()
    expect(state).toMatchObject({ phase: 'stopped', notice, unsentLines: 0, resumableUntil: null })
    expect(sim.count('stop')).toBe(stops)
    expect(textsOnDisk()).toEqual([])
  })

  it('believes a 401 only when the person really is signed out', async () => {
    await startRecording()
    const refused = { status: 401, body: { error: 'Unauthorized' } }
    sim.fault = () => refused
    say('mine')
    await advance(35 * SECOND)
    expect(state).toMatchObject({ phase: 'recording', unsentLines: 1 })

    signedOut = true
    await advance(35 * SECOND)
    expect(state).toMatchObject({ phase: 'stopped', notice: 'signed_out' })
    expect(textsOnDisk()).toEqual([])
  })

  it('hands over to another Mac, sending only what it heard before', async () => {
    await startRecording()
    sim.fault = (action) => (action === 'segments' ? 'offline' : null)
    say('before the takeover', { startMs: 1 })
    await advance(5 * SECOND)
    sim.end(sim.only(), 'takeover')
    say('after the takeover', { startMs: 10 * SECOND })
    await advance(30 * SECOND)
    expect(state).toMatchObject({ notice: 'stopped_elsewhere' })

    sim.fault = () => null
    await advance(MINUTE)
    expect(sim.texts()).toEqual(['before the takeover'])
    expect(sim.count('stop')).toBe(0)
    expect(state).toMatchObject({ phase: 'stopped', resumableUntil: null, unsentLines: 0 })
    expect(outbox.meetings()).toEqual([])
  })

  it('reopens a meeting Sim closed while the Mac was offline', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    say('in the tunnel')
    await advance(11 * MINUTE)
    sim.end(sim.only(), 'watchdog')
    sim.fault = () => null
    // The tracks reconnect first, and Sim refuses a session for a meeting it has closed.
    const session = recorder.openSpeechSession('me')
    await advance(SECOND)
    expect(await session).toBeNull()
    await advance(5 * SECOND)
    expect(sim.only().status).toBe('recording')
    expect(await recorder.openSpeechSession('me')).not.toBeNull()
    await advance(30 * SECOND)
    expect(state?.phase).toBe('recording')
    expect(sim.texts()).toEqual(['in the tunnel'])
  })

  it('stops, keeping every line, when the organization runs out of usage', async () => {
    await startRecording()
    say('paid for')
    sim.fault = (action) =>
      action === 'speech-session' ? { status: 402, body: { error: 'limit' } } : null
    void recorder.openSpeechSession('me')
    await advance(3 * SECOND)
    expect(state).toMatchObject({ phase: 'stopped', notice: 'out_of_usage' })
    expect(sim.texts()).toEqual(['paid for'])
  })

  it('ignores the answer to a heartbeat sent before the meeting was resumed', async () => {
    await startRecording()
    let release = () => {}
    const late = new Promise<void>((resolve) => {
      release = resolve
    })
    sim.delayHeartbeat = late
    await advance(30 * SECOND)
    sim.delayHeartbeat = null
    await recorder.stop()
    await settle()
    const resumed = recorder.resume()
    await settle()
    expect(await resumed).toEqual({ ok: true })
    release()
    await settle()
    expect(state).toMatchObject({ phase: 'recording', capture: 2 })
  })
})

describe('starting', () => {
  it('sends the same start again when the answer was lost, making one meeting', async () => {
    sim.fault = (action) => (action === 'start' ? 'reply_lost' : null)
    const failed = recorder.start({ organizationId: ORG })
    await settle()
    await advance(5 * SECOND)
    expect(await failed).toEqual({ ok: false, reason: 'offline' })

    sim.fault = () => null
    await advance(20 * SECOND)
    await startRecording()
    expect(sim.meetings.size).toBe(1)
    expect(capture.start).toHaveBeenCalledWith(expect.closeTo(25 * SECOND, -3))
  })

  it('makes a new meeting when Sim has given up on the lost one', async () => {
    sim.fault = (action) => (action === 'start' ? 'reply_lost' : null)
    const failed = recorder.start({ organizationId: ORG })
    await advance(5 * SECOND)
    await failed
    sim.end(sim.only(), 'watchdog')
    sim.fault = () => null
    await startRecording()
    expect(sim.meetings.size).toBe(2)
  })

  it('asks before ending a recording on another Mac', async () => {
    sim.meetings.set('other', {
      id: 'other',
      capture: 1,
      status: 'recording',
      endedBy: null,
      endedAt: null,
      startedAt: Date.now(),
      lines: new Map(),
      speakers: new Map(),
    })
    expect(await recorder.start({ organizationId: ORG })).toMatchObject({
      ok: false,
      reason: 'recording_elsewhere',
      activeMeeting: { id: 'other' },
    })
    expect(sim.only().status).toBe('recording')
    await startRecording({ takeover: true })
    expect(sim.only().endedBy).toBe('takeover')
  })

  it('never runs two recordings at once', async () => {
    const first = recorder.start({ organizationId: ORG })
    expect(await recorder.start({ organizationId: ORG })).toEqual({
      ok: false,
      reason: 'already_recording',
    })
    await settle()
    await first
    expect(sim.meetings.size).toBe(1)
  })

  it('hears out the last meeting before the next, so no line lands in the wrong one', async () => {
    await startRecording()
    const first = sim.only().id
    let heardOut = () => {}
    capture.halt.mockImplementation(
      () =>
        new Promise((resolve) => {
          heardOut = resolve
        })
    )
    void recorder.stop()
    const next = recorder.start({ organizationId: ORG, takeover: true })
    await settle()
    say('last words')
    heardOut()
    await settle()
    expect(await next).toEqual({ ok: true })
    await advance(3 * SECOND)
    expect(sim.only().id).toBe(first)
    expect(sim.texts()).toEqual(['last words'])
  })
})

describe('time', () => {
  it('pauses and resumes at once for Sim, and hears nothing in between', async () => {
    await startRecording()
    recorder.pause()
    await settle()
    expect(sim.only().status).toBe('paused')
    expect(await recorder.openSpeechSession('me')).toBeNull()
    await advance(MINUTE)

    capture.start.mockClear()
    sim.delayHeartbeat = new Promise((resolve) => setImmediate(resolve))
    await recorder.resume()
    expect(await recorder.openSpeechSession('me')).not.toBeNull()
    expect(sim.only().status).toBe('recording')
    expect(capture.start).toHaveBeenCalledWith(expect.closeTo(MINUTE, -3))
  })

  it('stops after three hours of the meeting, whatever the system clock does', async () => {
    await startRecording()
    vi.setSystemTime(Date.now() - 24 * 60 * MINUTE)
    await advance(169 * MINUTE)
    expect(state?.prompt).toBeNull()
    vi.setSystemTime(Date.now() + 48 * 60 * MINUTE)
    await advance(2 * MINUTE)
    expect(state).toMatchObject({ phase: 'recording', prompt: 'stopping_soon' })
    await advance(10 * MINUTE)
    expect(state).toMatchObject({ phase: 'stopped', notice: 'time_limit', resumableUntil: null })
  }, 60_000)

  it('counts time asleep, even on a clock that stood still', async () => {
    await startRecording()
    await advance(MINUTE)
    recorder.suspend()
    vi.setSystemTime(Date.now() + 10 * MINUTE)
    recorder.wake()
    expect(capture.sync).toHaveBeenCalledWith(expect.closeTo(11 * MINUTE, -3))
  })

  it('asks after its calendar event, then stops unless told to go on', async () => {
    const scheduledEndAt = () => new Date(Date.now() + MINUTE).toISOString()
    await startRecording({ scheduledEndAt: scheduledEndAt() })
    await advance(9 * MINUTE + 5 * SECOND)
    expect(state?.prompt).toBe('still_recording')
    recorder.keepRecording()
    await advance(5 * MINUTE)
    expect(state).toMatchObject({ phase: 'recording', prompt: null })
    await recorder.stop()
    await settle()

    await startRecording({ scheduledEndAt: scheduledEndAt() })
    await advance(11 * MINUTE + 5 * SECOND)
    expect(state).toMatchObject({ phase: 'stopped', notice: 'calendar_event_ended' })
  })

  it('does not stop for a question the Mac slept through', async () => {
    await startRecording({ scheduledEndAt: new Date(Date.now() + MINUTE).toISOString() })
    recorder.suspend()
    vi.setSystemTime(Date.now() + 30 * MINUTE)
    recorder.wake()
    await settle()
    expect(state).toMatchObject({ phase: 'recording', prompt: 'still_recording' })
    await advance(2 * MINUTE + 10 * SECOND)
    expect(state?.phase).toBe('stopped')
  })
})

describe('tracks', () => {
  it('goes on with one track, and stops when both have failed', async () => {
    await startRecording()
    recorder.heard({ type: 'track', track: 'others', status: 'failed' })
    expect(state).toMatchObject({ phase: 'recording', tracks: { others: 'failed' } })
    recorder.heard({ type: 'track', track: 'me', status: 'failed' })
    await settle()
    expect(state).toMatchObject({ phase: 'stopped', notice: 'capture_failed' })
  })

  it('pauses after two minutes without transcription, but only while Sim is reachable', async () => {
    await startRecording()
    for (const track of ['me', 'others'] as const) {
      recorder.heard({ type: 'track', track, status: 'reconnecting' })
    }
    sim.fault = () => 'offline'
    await advance(5 * MINUTE)
    expect(state?.phase).toBe('recording')
    sim.fault = () => null
    await advance(3 * MINUTE)
    expect(state).toMatchObject({ phase: 'paused', notice: 'transcription_unavailable' })
  })
})

describe('speakers', () => {
  const speaker = (ref: string, speakerLabel: string) =>
    recorder.heard({ type: 'speaker', ref, speakerLabel })
  const labelled = () =>
    Object.fromEntries(
      [...sim.only().speakers].map(([seq, label]) => [sim.only().lines.get(seq)?.text, label])
    )

  it('labels a line once Sim has it, under whatever number it ended up with', async () => {
    await startRecording()
    const held = { seq: 0, capture: 1, kind: 'speech', track: 'me', text: 'old' } as const
    sim.only().lines.set(0, { ...held, startMs: 0, endMs: 1 })
    say('moved', { ref: 'others:1:0' })
    speaker('others:1:0', 'Speaker 1')
    say('plain', { ref: 'others:1:1' })
    await advance(5 * SECOND)
    expect(labelled()).toEqual({ moved: 'Speaker 1' })
    speaker('others:1:0', 'Speaker 2')
    speaker('others:1:1', 'Speaker 3')
    await advance(5 * SECOND)
    expect(labelled()).toEqual({ moved: 'Speaker 2', plain: 'Speaker 3' })
  })

  it('sends a label changed while the old one was on its way', async () => {
    await startRecording()
    say('corrected', { ref: 'others:1:0' })
    await advance(3 * SECOND)
    speaker('others:1:0', 'Speaker 1')
    sim.fault = (action) => {
      if (action === 'segments') speaker('others:1:0', 'Speaker 2')
      return null
    }
    await advance(3 * SECOND)
    sim.fault = () => null
    await advance(3 * SECOND)
    expect(labelled()).toEqual({ corrected: 'Speaker 2' })
  })

  it('keeps a label through a crash', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    say('who said it', { ref: 'others:1:0' })
    speaker('others:1:0', 'Speaker 2')
    await settle()
    await crash()
    sim.fault = () => null
    await launch()
    expect(labelled()).toEqual({ 'who said it': 'Speaker 2' })
    expect(sim.only().endedBy).toBe('owner')
  })

  it('never lets a refused label hold up the Stop', async () => {
    await startRecording()
    say('said', { ref: 'others:1:0' })
    await advance(3 * SECOND)
    sim.fault = (action) =>
      action === 'segments' ? { status: 400, body: { error: 'lines: too small' } } : null
    speaker('others:1:0', 'Speaker 1')
    await recorder.stop()
    await settle()
    expect(sim.only().endedBy).toBe('owner')
    expect(state?.phase).toBe('stopped')
  })
})

it('ends when Sim refuses speech-to-text because the recording is over', async () => {
  await startRecording()
  sim.end(sim.only(), 'takeover')
  expect(await recorder.openSpeechSession('me')).toBeNull()
  await settle()
  expect(state?.phase).toBe('stopped')
})

it('leaves nothing behind for the next account when signing out mid-recording', async () => {
  await startRecording()
  sim.fault = () => 'offline'
  say('private')
  await settle()
  recorder.dispose()
  await outbox.close()
  const requests = sim.requests.length

  say('more')
  await advance(MINUTE)
  expect(state).toBeNull()
  expect(sim.requests).toHaveLength(requests)
})
