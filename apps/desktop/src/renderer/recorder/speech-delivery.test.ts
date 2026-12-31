import { connectSpeech } from '@sim/speech-protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SpeechTrack } from '@/renderer/recorder/speech-track'
import { type CaptureEvent, MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'
import { SpeechServer } from '@/test/speech-server'

const CHUNK_MS = 250
const CHUNK_SAMPLES = (MEETING_SAMPLE_RATE * CHUNK_MS) / 1_000
const LOUD = 2_000

const RECONNECTING: CaptureEvent = { type: 'track', track: 'me', status: 'reconnecting' }

let server: SpeechServer
let reachable: boolean
let opened: number
let events: CaptureEvent[]
let track: SpeechTrack
let chunks: number

/** Lets the meeting go on in silence, for real. */
async function keepQuiet(seconds: number): Promise<void> {
  const until = chunks + seconds * 4
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      track.push(new Int16Array(CHUNK_SAMPLES), chunks * CHUNK_MS)
      chunks += 1
      if (chunks < until) return
      clearInterval(timer)
      resolve()
    }, CHUNK_MS)
  })
}

/** Sound that says which chunk it is. */
function speak(seconds: number): void {
  for (let i = 0; i < seconds * 4; i += 1) {
    track.push(new Int16Array(CHUNK_SAMPLES).fill(LOUD + chunks), chunks * CHUNK_MS)
    chunks += 1
  }
}

const heard = (session: number) => {
  const { samples } = server.sessions[session]
  return Array.from(
    { length: samples.length / CHUNK_SAMPLES },
    (_, i) => samples[i * CHUNK_SAMPLES] - LOUD
  )
}
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)

beforeEach(async () => {
  server = await SpeechServer.listen()
  reachable = true
  opened = 0
  events = []
  chunks = 0
  track = new SpeechTrack({
    track: 'me',
    openSession: async () => {
      if (!reachable) return { retryAfterMs: null }
      opened += 1
      return {
        protocol: 'elevenlabs-realtime',
        url: server.url,
        sampleRate: 16_000,
        maxDurationMs: 900_000,
      }
    },
    connect: connectSpeech,
    emit: (event) => events.push(event),
    keyterms: () => null,
  })
})

afterEach(async () => {
  await track.finish()
  await server.close()
})

it('delivers half a minute held through an outage, once, over one slow connection', async () => {
  reachable = false
  speak(30)
  await vi.waitFor(() => expect(events).toContainEqual(RECONNECTING), 5_000)
  // Five times the speed of speech.
  server.bytesPerSecond = 5 * 43_000
  reachable = true
  await vi.waitFor(() => expect(heard(0)).toEqual(range(0, 120)), 25_000)
  speak(1)
  await vi.waitFor(() => expect(heard(0)).toEqual(range(0, 124)), 5_000)
  expect(opened).toBe(1)
}, 40_000)

it('finds another connection when one has gone without a word, and sends it all again', async () => {
  speak(1)
  await vi.waitFor(() => expect(heard(0)).toEqual(range(0, 4)), 5_000)
  server.gone = true
  speak(10)
  const speaking = setInterval(() => speak(0.25), CHUNK_MS)
  await vi.waitFor(() => expect(events).toContainEqual(RECONNECTING), 25_000)
  clearInterval(speaking)
  server.gone = false
  await vi.waitFor(() => expect(heard(1)).toEqual(range(0, chunks)), 25_000)
  expect(opened).toBe(2)
  expect(events.filter(({ type }) => type === 'line')).toEqual([])
}, 60_000)

it('keeps one connection through a quiet call and a short pause in it', async () => {
  speak(1)
  await keepQuiet(17.5)
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + 11_000)
  await keepQuiet(3)
  expect(opened).toBe(1)
  expect(server.sessions.map(({ closed }) => closed)).toEqual([false])
  expect(events).not.toContainEqual(RECONNECTING)
}, 40_000)

it('passes on that two speakers were one', async () => {
  speak(1)
  await vi.waitFor(() => expect(heard(0)).toEqual(range(0, 4)), 5_000)
  const [session] = server.sessions
  session.send({ message_type: 'speakers_merged', from_speaker_id: 'a', to_speaker_id: 'b' })
  await vi.waitFor(() =>
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'speakers-merged', from: 'a', to: 'b' })
    )
  )
})

it('settles a line still waiting for its times when its owner closes it', async () => {
  const segments: string[] = []
  const heard: string[] = []
  const session = {
    protocol: 'elevenlabs-realtime',
    url: `${server.url}&include_timestamps=true`,
    sampleRate: 16_000,
    maxDurationMs: 900_000,
  } as const
  const connection = connectSpeech(session, {
    onReady: () => {},
    onPartial: (text) => void heard.push(text),
    onSegment: ({ text }) => void segments.push(text),
    onSpeaker: () => {},
    onSpeakersMerged: () => {},
    onClosed: () => {},
  })
  await vi.waitFor(() => expect(server.sessions).toHaveLength(1))
  server.sessions[0].send({ message_type: 'committed_transcript', text: 'last words' })
  server.sessions[0].send({ message_type: 'partial_transcript', text: 'after' })
  await vi.waitFor(() => expect(heard).toEqual(['after']))
  connection.close()
  expect(segments).toEqual(['last words'])
})

it('says what did not fit', async () => {
  reachable = false
  speak(45)
  await vi.waitFor(() => expect(events).toContainEqual(RECONNECTING), 5_000)
  reachable = true
  await vi.waitFor(() => expect(heard(0)).toEqual(range(60, 180)), 25_000)
  expect(events).toContainEqual({
    type: 'line',
    line: { track: 'me', kind: 'gap', text: '', startMs: 0, endMs: 15_000 },
  })
}, 40_000)
