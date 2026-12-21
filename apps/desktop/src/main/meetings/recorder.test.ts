import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { DesktopMeetingRecording, DesktopMeetingTranscriptEvent } from '@sim/desktop-bridge'
import { isRecordLike } from '@sim/utils/object'
import { safeStorage } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import type { PutAudio } from '@/main/meetings/audio-uploader'
import { AudioVault } from '@/main/meetings/audio-vault'
import { createMeetingClient, type SpeakerTurn, type TranscriptLine } from '@/main/meetings/client'
import { createMeetingOutbox, type MeetingOutbox } from '@/main/meetings/outbox'
import { MeetingRecorder } from '@/main/meetings/recorder'
import type { HeardLine } from '@/shared/meeting-capture'

const ORG = 'org-1'
const SECOND = 1_000
const MINUTE = 60 * SECOND

interface SimMeeting {
  id: string
  deviceId: string
  capture: number
  status: 'recording' | 'paused' | 'processing'
  endedBy: 'owner' | 'watchdog' | 'takeover' | null
  endedAt: number | null
  startedAt: number
  lines: Map<number, TranscriptLine>
  speakers: Map<number, string>
  /** What each speaker label is called. */
  speakerNames: Map<string, string>
  /** Who the meeting app showed speaking, each once. */
  speakerTurns: SpeakerTurn[]
  /** How many turns it held when its Stop came. */
  turnsAtStop: number | null
}

interface RequestBody {
  id: string
  deviceId: string
  takeover: boolean
  lines: TranscriptLine[]
  speakers?: { seq: number; label: string }[]
  speakerNames?: { label: string; name: string }[]
  speakerTurns?: SpeakerTurn[]
  capture: number
  status: 'recording' | 'paused'
  audio?: { tracks: { track: string; bytes: number }[] }
  track?: string
  outcome?: string
  timeline?: unknown[]
}

type Fault =
  | 'offline'
  | 'reply_lost'
  | 'error_page'
  | { status: number; body: unknown; headers?: Record<string, string> }

/** Sim's side of the recorder routes, keeping the rules `lib/meetings/recording.ts` keeps. */
class FakeSim {
  meetings = new Map<string, SimMeeting>()
  requests: { action: string }[] = []
  /** Consulted before each request; a fault answers in Sim's place. */
  fault: (action: string) => Fault | null = () => null
  /** How far its clock is from this Mac's. */
  clockOffMs = 0
  /** Heartbeats take effect only after it. */
  delayHeartbeat: Promise<void> | null = null
  reused = 0
  /** Every line Sim was sent, however many times. */
  received = 0
  /** The key terms heartbeats answer with; left out while undefined. */
  keyterms: string[] | undefined
  /** The audio each Stop said this Mac holds. */
  stopAudio: (RequestBody['audio'] | undefined)[] = []
  /** Whether a Stop that names audio is answered with where to send it, and until when. */
  wantsAudio: { expiresAt: string } | null = null
  /** What this Mac said of each upload. */
  audioReports: Pick<RequestBody, 'track' | 'outcome' | 'timeline'>[] = []
  /** The lines and speakers a resume answers with, as Sim gives them after transcribing again. */
  resumeNumbers: { nextSeq: number; nextSpeaker: number } | null = null

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const [, id = '', action = 'start'] =
      /\/meetings(?:\/([^/]+)\/([^/]+))?$/.exec(new URL(url).pathname) ?? []
    const body: RequestBody = JSON.parse(String(init.body))
    const fault = this.fault(action)
    if (fault === 'offline') throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
    if (fault === 'error_page') return new Response('<h1>Forbidden</h1>', { status: 403 })
    if (fault && fault !== 'reply_lost') {
      return Response.json(fault.body, { status: fault.status, headers: fault.headers })
    }
    this.requests.push({ action })
    if (action === 'heartbeat') await this.delayHeartbeat
    const [status, answer] = this.answer(action, id, body)
    if (fault === 'reply_lost') throw new TypeError('net::ERR_CONNECTION_RESET')
    const date = new Date(Date.now() + this.clockOffMs).toUTCString()
    return Response.json(answer, { status, headers: { date } })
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
          startedAt: new Date(meeting.startedAt + this.clockOffMs).toISOString(),
          endedAt: null,
          ...(action === 'heartbeat' && this.keyterms ? { keyterms: this.keyterms } : {}),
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
            onThisDevice: active.deviceId === body.deviceId,
          },
        })
      }
      if (active) this.end(active, 'takeover')
      const meeting: SimMeeting = {
        id: body.id,
        deviceId: body.deviceId,
        capture: 1,
        status: 'recording',
        endedBy: null,
        endedAt: null,
        startedAt: Date.now(),
        lines: new Map(),
        speakers: new Map(),
        speakerNames: new Map(),
        speakerTurns: [],
        turnsAtStop: null,
      }
      this.meetings.set(meeting.id, meeting)
      return ok(meeting)
    }

    const meeting = this.meetings.get(id)
    if (!meeting) return [404, { error: 'Meeting not found' }]
    const over = () => conflict(meeting.endedBy === 'takeover' ? 'stopped_elsewhere' : 'stopped')
    switch (action) {
      case 'segments': {
        // As Sim's own route refuses them.
        if (body.lines.length > 200 || (body.speakers?.length ?? 0) > 1_000) {
          return [400, { error: 'lines: too big' }]
        }
        const names = body.speakerNames ?? []
        const badName = names.some(
          ({ label, name }) =>
            !/^Speaker [1-9]\d{0,2}$/.test(label) || !name.trim() || name.trim().length > 100
        )
        if (names.length > 999 || badName) return [400, { error: 'speakerNames: invalid' }]
        this.received += body.lines.length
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
        for (const { label, name } of names) meeting.speakerNames.set(label, name.trim())
        for (const turn of body.speakerTurns ?? []) {
          if (!meeting.speakerTurns.some((kept) => isDeepStrictEqual(kept, turn))) {
            meeting.speakerTurns.push(turn)
          }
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
      case 'stop': {
        meeting.turnsAtStop ??= meeting.speakerTurns.length
        if (body.capture === meeting.capture) {
          if (isActive(meeting)) this.end(meeting, 'owner')
          else if (meeting.endedBy === 'watchdog') meeting.endedBy = 'owner'
        }
        this.stopAudio.push(body.audio)
        const uploads =
          body.audio && this.wantsAudio
            ? body.audio.tracks.map(({ track }) => ({
                track,
                url: `https://storage.test/${track}`,
                headers: { 'Content-Type': 'audio/ogg' },
                expiresAt: this.wantsAudio?.expiresAt,
              }))
            : null
        return [
          200,
          { resumable: meeting.endedBy === 'owner', ...(uploads ? { audio: { uploads } } : {}) },
        ]
      }
      case 'audio': {
        const { track, outcome, timeline } = body
        this.audioReports.push({ track, outcome, ...(timeline ? { timeline } : {}) })
        return [200, { accepted: true }]
      }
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
        if (this.resumeNumbers) {
          const [status, answer] = ok(meeting)
          return [status, isRecordLike(answer) ? { ...answer, ...this.resumeNumbers } : answer]
        }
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
            maxDurationMs: 15 * MINUTE,
          },
        ]
    }
    return [404, { error: 'Not found' }]
  }
}

let sim: FakeSim
let filePath: string
let signedOut: boolean
/** The app fails to show that a recording is over, once. */
let failsWhenStopped: boolean
let outbox: MeetingOutbox
let recorder: MeetingRecorder
let capture: ReturnType<typeof fakeCapture>
let state: DesktopMeetingRecording | null
let transcript: DesktopMeetingTranscriptEvent[]
/** The meetings told of as over. */
let settled: string[]
let audioDir: string
let vault: AudioVault
/** What reached storage, by URL. */
let stored: Map<string, Buffer>
/** How storage answers a PUT. */
let storageStatus: number
/** Answers storage gives a URL first, in turn, before {@link storageStatus}. */
let storageAnswers: Map<string, number[]>
/** Set to hold every PUT until its signal aborts, keeping their signals. */
let heldPuts: AbortSignal[] | null = null
/** Who the meeting app showed speaking, as the speaker watch gives them: at any take, or the final. */
let appTurns: { pending: SpeakerTurn[]; final: SpeakerTurn[] }

function fakeCapture() {
  return {
    start: vi.fn(),
    pause: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    halt: vi.fn(async () => {}),
    abort: vi.fn(),
    retry: vi.fn(),
    switchMicrophone: vi.fn(),
    updateKeyterms: vi.fn(),
  }
}

/** The app as it is after a launch, with whatever the last run left on disk. */
async function launch(): Promise<void> {
  outbox = createMeetingOutbox(filePath)
  await outbox.load()
  capture = fakeCapture()
  vault = new AudioVault(audioDir)
  const put: PutAudio = async ({ url, body, bytes, signal }) => {
    const chunks: Buffer[] = []
    for await (const chunk of body) chunks.push(Buffer.from(chunk))
    const sent = Buffer.concat(chunks)
    expect(sent.length).toBe(bytes)
    if (heldPuts) {
      heldPuts.push(signal)
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason))
      )
    }
    stored.set(url, sent)
    return storageAnswers.get(url)?.shift() ?? storageStatus
  }
  recorder = new MeetingRecorder({
    client: createMeetingClient({ origin: () => 'https://sim.test', fetch: sim.fetch }),
    outbox,
    capture,
    audio: { vault, put },
    deviceId: 'device-1',
    isSignedOut: async () => signedOut,
    onState: (next) => {
      state = next
      if (failsWhenStopped && next?.phase === 'stopped') {
        failsWhenStopped = false
        throw new Error('The pill failed')
      }
    },
    onSettled: ({ id }) => settled.push(id),
    onTranscript: (event) => transcript.push(event),
    takeSpeakerTurns: (_meetingId, final) => [
      ...appTurns.pending.splice(0),
      ...(final ? appTurns.final.splice(0) : []),
    ],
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
  failsWhenStopped = false
  signedOut = false
  state = null
  transcript = []
  settled = []
  appTurns = { pending: [], final: [] }
  filePath = join(await mkdtemp(join(tmpdir(), 'sim-meetings-')), 'outbox.json')
  audioDir = join(dirname(filePath), 'meeting-audio')
  stored = new Map()
  storageStatus = 200
  storageAnswers = new Map()
  heldPuts = null
  await launch()
})

afterEach(() => {
  recorder.dispose()
  vi.useRealTimers()
})

describe('uploading', () => {
  it('sends a backlog of hours, in batches Sim takes, in order, once, with who said what', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    for (let i = 0; i < 450; i += 1) {
      const ref = `others:a:${i}`
      say(`line ${i}`, { track: 'others', ref, startMs: i * SECOND, endMs: i * SECOND + 500 })
      recorder.heard({ type: 'speaker', ref, session: 'others:a', speaker: `s${i % 3}` })
    }
    await advance(MINUTE)
    sim.fault = () => null
    await advance(MINUTE)
    expect(sim.texts()).toEqual(Array.from({ length: 450 }, (_, i) => `line ${i}`))
    expect(sim.received).toBe(450)
    const labels = [...sim.only().speakers.entries()].sort(([a], [b]) => a - b)
    expect(labels.map(([, label]) => label)).toEqual(
      Array.from({ length: 450 }, (_, i) => `Speaker ${(i % 3) + 1}`)
    )
  })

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
    const shown = new Map<number, string>()
    for (const event of transcript) {
      if (event.type !== 'line') continue
      if (event.replacesSeq !== undefined) shown.delete(event.replacesSeq)
      shown.set(event.seq, event.text)
    }
    expect([...shown]).toEqual([...sim.only().lines].slice(1).map(([seq, { text }]) => [seq, text]))
  })

  it('keeps the last line, heard as the recording is stopped', async () => {
    await startRecording()
    capture.halt.mockImplementation(async () => say('goodbye'))
    await recorder.stop()
    await settle()
    expect(sim.texts()).toEqual(['goodbye'])
    expect(sim.only().endedBy).toBe('owner')
  })

  it('keeps every line through hours of Sim being unavailable, and sends them in order', async () => {
    const said: string[] = []
    await startRecording()
    say('before', { ref: 'others:a:0' })
    await advance(3 * SECOND)
    sim.fault = (action) =>
      action === 'start' ? null : { status: 503, body: { error: 'Not available right now' } }
    const label = { type: 'speaker', ref: 'others:a:0', session: 'others:a', speaker: 'x' } as const
    recorder.heard(label)
    await advance(10 * SECOND)
    for (let i = 0; i < 170; i += 1) {
      said.push(`line ${i}`)
      say(`line ${i}`)
      await advance(MINUTE)
    }
    expect(state).toMatchObject({
      phase: 'recording',
      connection: 'reconnecting',
      unsentLines: 170,
    })
    expect(textsOnDisk()).toEqual(said)
    const { length } = sim.requests
    void recorder.stop()
    await advance(5 * MINUTE)
    expect(state?.phase).toBe('saving')
    expect(sim.requests).toHaveLength(length)

    sim.fault = () => null
    await advance(MINUTE)
    expect(sim.texts()).toEqual(['before', ...said])
    expect([...sim.only().speakers.values()]).toEqual(['Speaker 1'])
    expect(sim.only().endedBy).toBe('owner')
  }, 60_000)

  it('goes on after something that followed a pass went wrong', async () => {
    await startRecording()
    sim.end(sim.only(), 'takeover')
    failsWhenStopped = true
    await advance(30 * SECOND)
    expect(failsWhenStopped).toBe(false)

    await startRecording()
    say('heard after it')
    await advance(MINUTE)
    expect([...sim.meetings.values()][1].lines.size).toBe(1)
  })

  it('has not stopped until its last words are in, however often it is asked', async () => {
    await startRecording()
    let heardOut = () => {}
    capture.halt.mockImplementation(
      () =>
        new Promise((resolve) => {
          heardOut = resolve
        })
    )
    void recorder.stop()
    const stopped = vi.fn()
    void recorder.stop().then(stopped)
    await settle()
    expect(stopped).not.toHaveBeenCalled()
    heardOut()
    await settle()
    expect(stopped).toHaveBeenCalled()
  })

  it('waits as long as Sim asks, though a line comes meanwhile', async () => {
    await startRecording()
    const limited = {
      status: 429,
      body: { error: 'Too many requests' },
      headers: { 'retry-after': '60' },
    }
    let attempts = 0
    sim.fault = (action) => {
      if (action !== 'segments') return null
      attempts += 1
      if (attempts === 1) say('while it was refused')
      return limited
    }
    say('first')
    await advance(3 * SECOND)
    expect(attempts).toBe(1)
    await advance(50 * SECOND)
    expect(attempts).toBe(1)
    sim.fault = () => null
    await advance(20 * SECOND)
    expect(sim.texts()).toEqual(['first', 'while it was refused'])
  })

  it('numbers each line itself, whatever the page says', async () => {
    await startRecording()
    const line = { track: 'me', kind: 'speech', text: 'mine', startMs: 0, endMs: 1 } as const
    const claimed = { ...line, seq: 41, capture: 7 }
    recorder.heard({ type: 'line', line: claimed })
    await advance(3 * SECOND)
    expect([...sim.only().lines.values()]).toEqual([{ ...line, seq: 0, capture: 1 }])
  })

  it('does not send again what Sim took as the app let go of the account', async () => {
    await startRecording()
    sim.fault = (action) => {
      if (action === 'segments') recorder.dispose()
      return null
    }
    say('taken')
    await advance(3 * SECOND)
    await outbox.saved()
    expect(textsOnDisk()).toEqual([])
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
    expect(settled).toEqual([sim.only().id])
    expect(sim.texts()).toEqual(['first meeting'])
    expect([...sim.meetings.values()].map(({ status }) => status)).toEqual([
      'processing',
      'recording',
    ])
  })

  it('drops lines nobody collected for a week', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    say('old news', { ref: 'others:a:0' })
    recorder.heard({ type: 'speaker', ref: 'others:a:0', session: 'others:a', speaker: 'x' })
    await settle()
    await crash()
    vi.setSystemTime(Date.now() + 7 * 24 * 60 * MINUTE)
    await launch()
    expect(outbox.meetings()[0].speakers).toEqual([])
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
    expect(capture.abort).toHaveBeenCalled()
  })

  it('keeps what is unsent when the session ends, and sends nothing more of it as anyone', async () => {
    await startRecording()
    sim.fault = () => ({ status: 401, body: { error: 'Unauthorized' } })
    signedOut = true
    say('for her return')
    await advance(35 * SECOND)
    sim.fault = () => null
    const requests = sim.requests.length
    await advance(10 * MINUTE)
    expect(await recorder.start({ organizationId: ORG })).toEqual({
      ok: false,
      reason: 'signed_out',
    })
    expect(sim.requests).toHaveLength(requests)
    expect(textsOnDisk()).toEqual(['for her return'])

    recorder.dispose()
    await outbox.close()
    await launch()
    expect(sim.texts()).toEqual(['for her return'])
    expect(sim.only().endedBy).toBe('owner')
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
    expect(await session).not.toHaveProperty('url')
    await advance(5 * SECOND)
    expect(sim.only().status).toBe('recording')
    expect(await recorder.openSpeechSession('me')).toHaveProperty('url')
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
    expect(capture.start).toHaveBeenCalledWith(expect.closeTo(25 * SECOND, -3.5), false)
  })

  it.each(
    [0, 60 * MINUTE, -60 * MINUTE].flatMap((clockOffMs) => [
      { clockOffMs, fault: 'reply_lost' as const, afterMs: 5 * MINUTE, elapsedMs: 5 * MINUTE },
      { clockOffMs, fault: 'offline' as const, afterMs: 5 * MINUTE, elapsedMs: 0 },
      { clockOffMs, fault: 'offline' as const, afterMs: 240 * MINUTE, elapsedMs: 0 },
    ])
  )(
    'counts from when Sim has the meeting starting, however late that was heard: %o',
    async (is) => {
      sim.clockOffMs = is.clockOffMs
      sim.fault = (action) => (action === 'start' ? is.fault : null)
      const failed = recorder.start({ organizationId: ORG })
      await settle()
      await advance(5 * SECOND)
      expect(await failed).toMatchObject({ ok: false })

      sim.fault = () => null
      await advance(is.afterMs - 5 * SECOND)
      await startRecording()
      expect(capture.start).toHaveBeenLastCalledWith(expect.closeTo(is.elapsedMs, -3.5), false)
      await advance(MINUTE)
      expect(state?.phase).toBe('recording')
    }
  )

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
      deviceId: 'device-2',
      capture: 1,
      status: 'recording',
      endedBy: null,
      endedAt: null,
      startedAt: Date.now(),
      lines: new Map(),
      speakers: new Map(),
      speakerNames: new Map(),
      speakerTurns: [],
      turnsAtStop: null,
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

  it('ends without asking what Sim still records on this Mac after a sign-out', async () => {
    await startRecording()
    const left = sim.only()
    sim.fault = () => ({ status: 401, body: { error: 'Unauthorized' } })
    signedOut = true
    await advance(35 * SECOND)
    // Signing out deletes what is unsent, the Stop included.
    recorder.dispose()
    await outbox.close()
    rmSync(filePath, { force: true })
    sim.fault = () => null
    signedOut = false
    await launch()

    await startRecording()
    expect(left.endedBy).toBe('takeover')
    expect(sim.meetings.size).toBe(2)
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

  it.each(['start', 'resume'] as const)(
    'can be stopped while Sim is still to answer its %s',
    async (how) => {
      if (how === 'resume') {
        await startRecording()
        await recorder.stop()
        await settle()
      }
      const opening = how === 'start' ? recorder.start({ organizationId: ORG }) : recorder.resume()
      const stopped = recorder.stop()
      await settle()
      await Promise.all([opening, stopped])
      await settle()
      expect(sim.only()).toMatchObject({ endedBy: 'owner', capture: how === 'start' ? 1 : 2 })
      expect(state?.phase).toBe('stopped')
    }
  )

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
    expect(await recorder.openSpeechSession('me')).not.toHaveProperty('url')
    await advance(MINUTE)

    capture.start.mockClear()
    sim.delayHeartbeat = new Promise((resolve) => setImmediate(resolve))
    await recorder.resume()
    expect(await recorder.openSpeechSession('me')).toHaveProperty('url')
    expect(sim.only().status).toBe('recording')
    expect(capture.start).toHaveBeenCalledWith(expect.closeTo(MINUTE, -3), false)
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

  describe('asleep', () => {
    /** Closes the lid for a while. */
    async function sleepFor(ms: number, clockRunsOn = false): Promise<void> {
      recorder.suspend()
      await settle()
      vi.setSystemTime(Date.now() + ms)
      // The process's own clock may run on meanwhile, or may not.
      const now = performance.now.bind(performance)
      if (clockRunsOn) vi.spyOn(performance, 'now').mockImplementation(() => now() + ms)
      recorder.wake()
      await settle()
    }

    it('stops listening, and does not listen again until asked to', async () => {
      await startRecording()
      await advance(MINUTE)
      capture.start.mockClear()
      await sleepFor(9 * MINUTE)
      await advance(MINUTE)
      expect(capture.pause).toHaveBeenCalled()
      expect(capture.start).not.toHaveBeenCalled()
      expect(state).toMatchObject({ phase: 'paused', notice: 'sleep_paused' })
      expect(sim.only().status).toBe('paused')

      await recorder.resume()
      expect(capture.start).toHaveBeenCalledWith(expect.closeTo(11 * MINUTE, -3), false)
    })

    it('ends the recording after ten minutes, paused or not', async () => {
      await startRecording()
      recorder.pause()
      await sleepFor(10 * MINUTE)
      await settle()
      expect(state).toMatchObject({ phase: 'stopped', notice: 'sleep_stopped' })
      expect(sim.only().endedBy).toBe('owner')
    })

    it('does not count on once it is over, and goes on from then when resumed', async () => {
      await startRecording()
      await advance(MINUTE)
      await recorder.stop()
      await advance(5 * MINUTE)
      expect(recorder.state()?.elapsedMs).toBe(MINUTE)
      await recorder.resume()
      expect(recorder.state()?.elapsedMs).toBe(6 * MINUTE)
    })

    it('does not offer to resume a meeting another Mac took over meanwhile', async () => {
      await startRecording()
      recorder.suspend()
      await settle()
      sim.end(sim.only(), 'takeover')
      await sleepFor(10 * MINUTE)
      await settle()
      expect(state).toMatchObject({ phase: 'stopped', resumableUntil: null })
    })

    it.each([true, false])(
      'keeps a question waiting that nobody could have answered (%s)',
      async (clockRunsOn) => {
        await startRecording()
        await advance(MINUTE)
        recorder.askStillRecording()
        await settle()
        expect(state?.prompt).toBe('still_recording')
        await sleepFor(9 * MINUTE, clockRunsOn)
        expect(state).toMatchObject({ phase: 'paused', prompt: 'still_recording' })
        await advance(2 * MINUTE + 10 * SECOND)
        expect(state?.phase).toBe('stopped')
      }
    )
  })
})

describe('tracks', () => {
  it('hears again when its page dies, but not over and over', async () => {
    await startRecording()
    await advance(MINUTE)
    capture.start.mockClear()
    recorder.captureCrashed()
    expect(capture.start).toHaveBeenCalledWith(expect.closeTo(MINUTE, -3), false)
    await advance(30 * SECOND)
    recorder.captureCrashed()
    await settle()
    expect(state).toMatchObject({ phase: 'stopped', notice: 'capture_failed' })
  })

  it('says what may be missing when its page dies, since each track’s last line', async () => {
    await startRecording()
    await advance(MINUTE)
    say('just now', { track: 'me', startMs: 50 * SECOND, endMs: 55 * SECOND })
    recorder.captureCrashed()
    await settle()
    recorder.pause()
    await advance(10 * SECOND)
    await recorder.resume()
    await advance(5 * SECOND)
    recorder.captureCrashed()
    await settle()
    const gaps = transcript.flatMap((event) =>
      event.type === 'line' && event.kind === 'gap'
        ? [[event.track, Math.round(event.startMs / SECOND), Math.round(event.endMs / SECOND)]]
        : []
    )
    expect(gaps).toEqual([
      ['me', 55, 60],
      ['others', 30, 60],
      ['me', 70, 75],
      ['others', 70, 75],
    ])
  })

  it('goes on with one track, and stops when both have failed', async () => {
    await startRecording()
    recorder.heard({ type: 'track', track: 'others', status: 'failed' })
    expect(state).toMatchObject({ phase: 'recording', tracks: { others: 'failed' } })
    recorder.heard({ type: 'track', track: 'me', status: 'failed' })
    await settle()
    expect(state).toMatchObject({ phase: 'stopped', notice: 'capture_failed' })
  })

  it('keeps hearing through a long transcription outage, and transcribes again after it', async () => {
    await startRecording()
    recorder.heard({ type: 'track', track: 'me', status: 'reconnecting' })
    recorder.heard({ type: 'track', track: 'others', status: 'reconnecting' })
    await advance(10 * MINUTE)
    expect(state).toMatchObject({ phase: 'recording', notice: null })
    expect(capture.pause).not.toHaveBeenCalled()

    expect(await recorder.openSpeechSession('me')).toHaveProperty('url')
    recorder.heard({ type: 'track', track: 'me', status: 'live' })
    say('back again', { startMs: 10 * MINUTE, endMs: 10 * MINUTE + SECOND })
    await advance(3 * SECOND)
    expect(sim.texts()).toEqual(['back again'])
  })
})

describe('speakers', () => {
  const speaker = (ref: string, name: string) => {
    const session = ref.slice(0, ref.lastIndexOf(':'))
    recorder.heard({ type: 'speaker', ref, session, speaker: name })
  }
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
    expect(labelled()).toEqual({ 'who said it': 'Speaker 1' })
    expect(sim.only().endedBy).toBe('owner')
  })

  it('never gives two people one name, though their sessions do', async () => {
    await startRecording()
    say('first', { ref: 'others:a:0' })
    speaker('others:a:0', 'speaker_0')
    say('first again', { ref: 'others:a:1' })
    speaker('others:a:1', 'speaker_0')
    say('renewed', { ref: 'others:b:0' })
    speaker('others:b:0', 'speaker_0')
    await advance(5 * SECOND)
    await recorder.stop()
    await settle()
    const resumed = recorder.resume()
    await settle()
    await resumed
    say('resumed', { ref: 'others:c:0' })
    speaker('others:c:0', 'speaker_0')
    await advance(5 * SECOND)
    expect(labelled()).toEqual({
      first: 'Speaker 1',
      'first again': 'Speaker 1',
      renewed: 'Speaker 2',
      resumed: 'Speaker 3',
    })
  })

  it('calls people who turn out to be one by one name, in what they said before too', async () => {
    await startRecording()
    const merge = (from: string, to: string) =>
      recorder.heard({ type: 'speakers-merged', session: 'others:a', from, to })
    for (const [i, name] of ['x', 'y', 'z', 'x', 'w'].entries()) {
      say(`${name}${i}`, { ref: `others:a:${i}` })
      speaker(`others:a:${i}`, name)
    }
    await advance(5 * SECOND)
    merge('x', 'y')
    merge('y', 'z')
    // Someone it has not named anyone by yet.
    merge('w', 'v')
    merge('unheard', 'y')
    say('v5', { ref: 'others:a:5' })
    speaker('others:a:5', 'v')
    say('y6', { ref: 'others:a:6' })
    speaker('others:a:6', 'y')
    await advance(5 * SECOND)
    const z = 'Speaker 3'
    const w = 'Speaker 4'
    expect(labelled()).toEqual({ x0: z, y1: z, z2: z, x3: z, w4: w, v5: w, y6: z })
  })

  const names = () => Object.fromEntries(sim.only().speakerNames)
  const nameSpeakers = (session: string, speakerNames: Record<string, string>) =>
    recorder.heard({ type: 'speaker-names', session, names: speakerNames })

  it('sends what speakers are called under their labels, alone once their lines are sent', async () => {
    await startRecording()
    say('hello', { track: 'others', ref: 'others:a:0' })
    speaker('others:a:0', 'speaker_3')
    nameSpeakers('others:a', { speaker_3: 'Dana Kim', speaker_9: 'Lee Park' })
    await advance(5 * SECOND)
    // Nobody has a label for a speaker who has said nothing yet.
    expect(names()).toEqual({ 'Speaker 1': 'Dana Kim' })
    say('later', { track: 'others', ref: 'others:a:1' })
    speaker('others:a:1', 'speaker_9')
    await advance(5 * SECOND)
    expect(names()).toEqual({ 'Speaker 1': 'Dana Kim', 'Speaker 2': 'Lee Park' })
    const segments = sim.count('segments')
    nameSpeakers('others:a', { speaker_3: 'Dana Kimball', speaker_9: 'Lee Park' })
    await advance(5 * SECOND)
    expect(names()).toEqual({ 'Speaker 1': 'Dana Kimball', 'Speaker 2': 'Lee Park' })
    expect(sim.count('segments')).toBe(segments + 1)
    expect(outbox.meetings()[0].speakerNames).toEqual([])
  })

  it('names a speaker by the one they turned out to be', async () => {
    await startRecording()
    say('first', { track: 'others', ref: 'others:a:0' })
    speaker('others:a:0', 'speaker_0')
    nameSpeakers('others:a', { speaker_1: 'Dana Kim' })
    recorder.heard({
      type: 'speakers-merged',
      session: 'others:a',
      from: 'speaker_0',
      to: 'speaker_1',
    })
    await advance(5 * SECOND)
    expect(names()).toEqual({ 'Speaker 1': 'Dana Kim' })
  })

  it('keeps the name of a speaker merged into one nobody named', async () => {
    await startRecording()
    say('first', { track: 'others', ref: 'others:a:0' })
    speaker('others:a:0', 'speaker_0')
    say('second', { track: 'others', ref: 'others:a:1' })
    speaker('others:a:1', 'speaker_1')
    nameSpeakers('others:a', { speaker_0: 'Dana Kim' })
    recorder.heard({
      type: 'speakers-merged',
      session: 'others:a',
      from: 'speaker_0',
      to: 'speaker_1',
    })
    await advance(5 * SECOND)
    expect(labelled()).toEqual({ first: 'Speaker 2', second: 'Speaker 2' })
    expect(names()).toMatchObject({ 'Speaker 2': 'Dana Kim' })
  })

  it('cuts a name to what Sim keeps rather than lose it', async () => {
    await startRecording()
    say('hello', { track: 'others', ref: 'others:a:0' })
    speaker('others:a:0', 'speaker_0')
    nameSpeakers('others:a', { speaker_0: `  ${'n'.repeat(150)}` })
    await advance(5 * SECOND)
    expect(names()).toEqual({ 'Speaker 1': 'n'.repeat(100) })
  })

  it('cuts a name before a character it would split, rather than mangle it', async () => {
    await startRecording()
    say('hello', { track: 'others', ref: 'others:a:0' })
    speaker('others:a:0', 'speaker_0')
    nameSpeakers('others:a', { speaker_0: `${'n'.repeat(99)}😀` })
    await advance(5 * SECOND)
    expect(names()).toEqual({ 'Speaker 1': 'n'.repeat(99) })
  })

  it('numbers nobody for a speaker of a line it never heard', async () => {
    await startRecording()
    speaker('others:a:7', 'speaker_0')
    say('hello', { track: 'others', ref: 'others:a:8' })
    speaker('others:a:8', 'speaker_1')
    await advance(5 * SECOND)
    expect(labelled()).toEqual({ hello: 'Speaker 1' })
  })

  it('keeps the latest name through a crash', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    say('who said it', { track: 'others', ref: 'others:a:0' })
    speaker('others:a:0', 'speaker_0')
    nameSpeakers('others:a', { speaker_0: 'Dana' })
    nameSpeakers('others:a', { speaker_0: 'Dana Kim' })
    await settle()
    await crash()
    sim.fault = () => null
    await launch()
    expect(names()).toEqual({ 'Speaker 1': 'Dana Kim' })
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

describe('who the meeting app showed speaking', () => {
  const dana: SpeakerTurn = { kind: 'speaking', name: 'Dana', startMs: 0, endMs: 2 * SECOND }
  const sam: SpeakerTurn = { kind: 'speaking', name: 'Sam', startMs: 3 * SECOND, endMs: 5 * SECOND }

  it('sends it while recording, and what is left before the Stop', async () => {
    await startRecording()
    appTurns.pending.push(dana)
    await advance(MINUTE)
    expect(sim.only().speakerTurns).toEqual([dana])
    appTurns.final.push(sam)
    await recorder.stop()
    await advance(5 * SECOND)
    expect(sim.only().turnsAtStop).toBe(2)
    expect(sim.only().speakerTurns).toEqual([dana, sam])
  })

  it('keeps it through a crash until Sim has it', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    appTurns.pending.push(dana)
    await advance(MINUTE)
    await crash()
    sim.fault = () => null
    await launch()
    await advance(MINUTE)
    expect(sim.only().speakerTurns).toEqual([dana])
    expect(sim.count('stop')).toBe(1)
  })

  it('never holds up the Stop when Sim refuses it', async () => {
    await startRecording()
    await advance(5 * SECOND)
    sim.fault = (action) =>
      action === 'segments' ? { status: 400, body: { error: 'speakerTurns: invalid' } } : null
    appTurns.final.push(dana)
    await recorder.stop()
    await advance(MINUTE)
    expect(sim.count('stop')).toBe(1)
    expect(sim.only().speakerTurns).toEqual([])
    expect(outbox.meetings()).toEqual([])
  })
})

describe('key terms', () => {
  const told = () => capture.updateKeyterms.mock.calls.map(([terms]) => terms)

  it('has the capture listen for those Sim gives, the latest at every heartbeat', async () => {
    await startRecording()
    await advance(30 * SECOND)
    expect(told()).toEqual([])
    sim.keyterms = ['Dana Kim']
    await advance(30 * SECOND)
    expect(told()).toEqual([['Dana Kim']])
    sim.keyterms = ['Dana Kim', 'Sim']
    await advance(30 * SECOND)
    expect(told()).toEqual([['Dana Kim'], ['Dana Kim', 'Sim']])
  })

  it('tells them again to a capture started afresh', async () => {
    sim.keyterms = ['Dana Kim']
    await startRecording()
    await advance(30 * SECOND)
    recorder.captureCrashed()
    capture.updateKeyterms.mockClear()
    await advance(30 * SECOND)
    expect(told()).toEqual([['Dana Kim']])
  })
})

it('ends when Sim refuses speech-to-text because the recording is over', async () => {
  await startRecording()
  sim.end(sim.only(), 'takeover')
  expect(await recorder.openSpeechSession('me')).not.toHaveProperty('url')
  await settle()
  expect(state?.phase).toBe('stopped')
})

describe('asking whether the call is over', () => {
  it('stops two minutes later unless told to go on, and then never asks again', async () => {
    await startRecording()
    recorder.askStillRecording()
    expect(state?.prompt).toBe('still_recording')
    recorder.keepRecording()
    recorder.askStillRecording()
    await advance(5 * MINUTE)
    expect(state).toMatchObject({ phase: 'recording', prompt: null })
    await recorder.stop()
    await settle()

    await startRecording()
    recorder.askStillRecording()
    await advance(2 * MINUTE + 5 * SECOND)
    expect(state).toMatchObject({ phase: 'stopped', notice: 'call_ended' })
  })

  it('takes the question back when the call goes on', async () => {
    await startRecording()
    recorder.askStillRecording()
    recorder.callWentOn()
    await advance(5 * MINUTE)
    expect(state).toMatchObject({ phase: 'recording', prompt: null })
  })

  it('waits while someone in the call is still speaking, however long, and stops once nobody is', async () => {
    await startRecording()
    await advance(MINUTE)
    recorder.askStillRecording()
    for (let minutes = 2; minutes <= 11; minutes += 1) {
      await advance(MINUTE)
      say('still talking', { track: 'others', endMs: minutes * MINUTE })
    }
    expect(state?.phase).toBe('recording')
    await advance(2 * MINUTE + 5 * SECOND)
    expect(state).toMatchObject({ phase: 'stopped', notice: 'call_ended' })
  })

  it.each([
    ['me', 2 * MINUTE],
    ['others', 30 * SECOND],
  ] as const)('is not put off by %s speaking until %i', async (track, endMs) => {
    await startRecording()
    await advance(MINUTE)
    recorder.askStillRecording()
    await advance(MINUTE + 50 * SECOND)
    say('not the call', { track, endMs })
    await advance(30 * SECOND)
    expect(state?.phase).toBe('stopped')
  })
})

describe('the unsent lines on disk', () => {
  const directory = () => dirname(filePath)
  const files = () => readdirSync(directory())

  it.each([
    ['damaged', '{"version":1,"ciphertext":"bm90IGpzb24="}'],
    ['from another version', '{"version":2,"ciphertext":""}'],
    ['holding something else', '{"version":1,"ciphertext":"eyJtZWV0aW5ncyI6W3t9XX0="}'],
  ])('are set aside, not written over, when %s', async (_name, contents) => {
    recorder.dispose()
    writeFileSync(filePath, contents)
    await launch()
    await startRecording()
    sim.fault = () => 'offline'
    say('new')
    await settle()
    expect(textsOnDisk()).toEqual(['new'])
    const [aside] = files().filter((name) => name.endsWith('.unreadable'))
    expect(readFileSync(join(directory(), aside), 'utf8')).toBe(contents)
  })

  it('are left alone while there is no keychain to read them with', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    say('old')
    await settle()
    await crash()
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false)
    sim.fault = () => null
    await launch()
    await startRecording({ takeover: true })
    say('in memory only')
    await advance(3 * SECOND)
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
    expect(textsOnDisk()).toEqual(['old'])
    expect([...sim.meetings.values()][1].lines.size).toBe(1)
  })

  it('are saved once they can be, and until then the person is told', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    const diskFull = vi.mocked(safeStorage.encryptString).mockImplementation(() => {
      throw new Error('ENOSPC')
    })
    say('kept')
    await advance(10 * SECOND)
    expect(state?.cannotSave).toBe(true)
    diskFull.mockRestore()
    await advance(10 * SECOND)
    expect(textsOnDisk()).toEqual(['kept'])
    expect(state?.cannotSave).toBe(false)
  })

  it('never grow past what can be read back, and say so instead', async () => {
    await startRecording()
    sim.fault = () => 'offline'
    const tooMuch = vi
      .mocked(safeStorage.encryptString)
      .mockImplementation(() => Buffer.alloc(49 * 1024 * 1024))
    say('one too many')
    await advance(10 * SECOND)
    tooMuch.mockRestore()
    expect(state?.cannotSave).toBe(true)
    expect(statSync(filePath).size).toBeLessThan(64 * 1024 * 1024)
  })

  it('are not rewritten for nothing', async () => {
    await startRecording()
    say('kept')
    await settle()
    const { mtimeMs } = statSync(filePath)
    await crash()
    sim.fault = () => 'offline'
    await launch()
    await advance(MINUTE)
    expect(statSync(filePath).mtimeMs).toBe(mtimeMs)
  })
})

it('sends and shows nothing more once its account is let go mid-recording', async () => {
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

describe('audio kept for Sim to transcribe again', () => {
  const later = () => new Date(Date.now() + 15 * MINUTE).toISOString()
  const audioFiles = () => (existsSync(audioDir) ? readdirSync(audioDir) : [])

  /** What the recorder page hands on of a track: a stretch heard from `meetingMs`, three packets. */
  function hearAudio(track: 'me' | 'others', meetingMs = SECOND): void {
    recorder.heard({ type: 'audio-span', track, segment: 's1', segmentMs: 0, meetingMs })
    for (let i = 0; i < 3; i += 1) {
      const data = new Uint8Array([0xfc, i, 1, 2, 3])
      recorder.heard({ type: 'audio', track, segment: 's1', data, durationUs: 20_000 })
    }
  }

  async function recordWithAudio(): Promise<void> {
    const started = recorder.start({ organizationId: ORG }, { keepAudio: true })
    await settle()
    expect(await started).toEqual({ ok: true })
    expect(capture.start).toHaveBeenLastCalledWith(expect.any(Number), true)
    hearAudio('me')
    hearAudio('others')
  }

  it('names what it holds with its Stop, sends it where Sim says, reports it, and deletes it', async () => {
    sim.wantsAudio = { expiresAt: later() }
    await recordWithAudio()
    await recorder.stop()
    await advance(MINUTE)

    expect(sim.stopAudio).toEqual([
      {
        tracks: [
          { track: 'me', bytes: expect.any(Number) },
          { track: 'others', bytes: expect.any(Number) },
        ],
      },
    ])
    // Sealed files are read, sent and deleted on the thread pool, which the fake clock doesn't drive.
    await vi.waitFor(() => {
      expect(sim.audioReports).toHaveLength(2)
      expect(audioFiles()).toEqual([])
    })
    const sentMe = stored.get('https://storage.test/me')
    expect(sentMe?.subarray(0, 4).toString()).toBe('OggS')
    expect(sentMe?.length).toBe(sim.stopAudio[0]?.tracks[0].bytes)
    expect(sim.audioReports).toEqual(
      expect.arrayContaining([
        { track: 'me', outcome: 'uploaded', timeline: [{ fileMs: 0, meetingMs: SECOND }] },
        { track: 'others', outcome: 'uploaded', timeline: [{ fileMs: 0, meetingMs: SECOND }] },
      ])
    )
  })

  it('keeps no audio that comes once the recording is over, which nothing would seal', async () => {
    sim.wantsAudio = { expiresAt: later() }
    await recordWithAudio()
    await recorder.stop()
    await advance(MINUTE)
    await vi.waitFor(() => {
      expect(audioFiles()).toEqual([])
      expect(state?.phase).toBe('stopped')
    })
    // Packets the page still had queued.
    hearAudio('me')
    // Files are opened on the thread pool, which the fake clock doesn't drive.
    vi.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(audioFiles()).toEqual([])
  })

  it('deletes the audio at once when Sim does not ask for it', async () => {
    await recordWithAudio()
    // Files are written on the thread pool, which a few turns of the event loop may not outlast.
    await vi.waitFor(() => expect(audioFiles()).toHaveLength(2))
    await recorder.stop()
    await advance(MINUTE)
    await vi.waitFor(() => expect(audioFiles()).toEqual([]))
    expect(sim.stopAudio).toHaveLength(1)
    expect(stored.size).toBe(0)
    expect(sim.audioReports).toEqual([])
  })

  it('tells Sim the audio is unavailable once its URL has expired, and deletes it', async () => {
    sim.wantsAudio = { expiresAt: new Date(Date.now() - SECOND).toISOString() }
    await recordWithAudio()
    await recorder.stop()
    await advance(MINUTE)
    await vi.waitFor(() => {
      expect(sim.audioReports).toHaveLength(2)
      expect(audioFiles()).toEqual([])
    })
    expect(stored.size).toBe(0)
    expect(sim.audioReports).toEqual(
      expect.arrayContaining([
        { track: 'me', outcome: 'unavailable' },
        { track: 'others', outcome: 'unavailable' },
      ])
    )
  })

  it('stops an upload under way once the account is let go of', async () => {
    sim.wantsAudio = { expiresAt: later() }
    heldPuts = []
    await recordWithAudio()
    await recorder.stop()
    await advance(MINUTE)
    await vi.waitFor(() => expect(heldPuts).toHaveLength(2))
    recorder.dispose()
    expect(heldPuts.map(({ aborted }) => aborted)).toEqual([true, true])
  })

  it('takes storage refusing a retried PUT as already there for the upload it is', async () => {
    sim.wantsAudio = { expiresAt: later() }
    storageAnswers.set('https://storage.test/me', [503, 412])
    storageAnswers.set('https://storage.test/others', [503, 409])
    await recordWithAudio()
    await recorder.stop()
    // Past the backoff, then each try still reads the sealed file on the thread pool, which the
    // fake clock alone doesn't drive.
    await advance(MINUTE)
    await vi.waitFor(
      () =>
        expect(sim.audioReports.map(({ outcome }) => outcome)).toEqual(['uploaded', 'uploaded']),
      { timeout: 15_000 }
    )
    await vi.waitFor(() => expect(audioFiles()).toEqual([]))
  })

  it('takes an upload URL whose expiry is not a time as expired, without trying it', async () => {
    sim.wantsAudio = { expiresAt: 'not a time' }
    await recordWithAudio()
    await recorder.stop()
    await vi.waitFor(() =>
      expect(sim.audioReports.map(({ outcome }) => outcome)).toEqual(['unavailable', 'unavailable'])
    )
    expect(stored.size).toBe(0)
    await vi.waitFor(() => expect(audioFiles()).toEqual([]))
  })

  it('gives up on a track storage refuses, without trying it again', async () => {
    sim.wantsAudio = { expiresAt: later() }
    storageStatus = 403
    await recordWithAudio()
    await recorder.stop()
    await advance(MINUTE)
    await vi.waitFor(() =>
      expect(sim.audioReports.map(({ outcome }) => outcome)).toEqual(['unavailable', 'unavailable'])
    )
    // Deleting the files runs on the thread pool, which the fake clock alone doesn't drive.
    await vi.waitFor(() => expect(audioFiles()).toEqual([]))
  })

  it('names no audio in a Stop a later run sends: the keys went with the run that recorded it', async () => {
    sim.wantsAudio = { expiresAt: later() }
    await recordWithAudio()
    sim.fault = (action) => (action === 'stop' ? 'offline' : null)
    await recorder.stop()
    await advance(10 * SECOND)
    await crash()
    sim.fault = () => null
    await launch()
    await advance(MINUTE)
    expect(sim.stopAudio).toEqual([undefined])
    expect(stored.size).toBe(0)
  })

  it('keeps nothing of a meeting the organization does not have transcribed again', async () => {
    sim.wantsAudio = { expiresAt: later() }
    await startRecording()
    expect(capture.start).toHaveBeenLastCalledWith(expect.any(Number), false)
    hearAudio('me')
    await recorder.stop()
    await advance(MINUTE)
    await vi.waitFor(() => expect(audioFiles()).toEqual([]))
    expect(sim.stopAudio).toEqual([undefined])
  })

  it('numbers lines after the ones Sim gave a capture it transcribed again, once resumed', async () => {
    await startRecording()
    say('before')
    await recorder.stop()
    await advance(MINUTE)
    sim.resumeNumbers = { nextSeq: 500, nextSpeaker: 9 }
    await recorder.resume()
    await advance(SECOND)
    const ref = 'others:b:1'
    say('after', { track: 'others', ref })
    recorder.heard({ type: 'speaker', ref, session: 'others:b', speaker: 's0' })
    await advance(MINUTE)
    const after = [...sim.only().lines.values()].find(({ text }) => text === 'after')
    expect(after?.seq).toBe(500)
    expect([...sim.only().speakers.values()]).toEqual(['Speaker 9'])
  })
})
