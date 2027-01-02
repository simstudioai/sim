import { connectSpeech } from '@sim/speech-protocol'
import { afterEach, beforeEach } from 'vitest'
import { SpeechTrack } from '@/renderer/recorder/speech-track'
import { type CaptureEvent, MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'
import { SpeechServer } from '@/test/speech-server'

export const CHUNK_MS = 250
const CHUNK_SAMPLES = (MEETING_SAMPLE_RATE * CHUNK_MS) / 1_000
const LOUD = 2_000

export const RECONNECTING: CaptureEvent = { type: 'track', track: 'me', status: 'reconnecting' }

/** A meeting's own track, speaking to a speech server on this machine over real sockets. */
interface SpeechMeeting {
  readonly server: SpeechServer
  readonly track: SpeechTrack
  /** Whether a new speech session can be opened. */
  reachable: boolean
  /** How many speech sessions were opened. */
  opened: number
  events: CaptureEvent[]
  /** How many 250 ms chunks the meeting has produced. */
  chunks: number
  /** Sound that says which chunk it is. */
  speak(seconds: number): void
  /** Lets the meeting go on in silence, for real. */
  keepQuiet(seconds: number): Promise<void>
  /** Which chunks a session received, in order. */
  heard(session: number): number[]
}

export const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => from + i)

/**
 * Starts a fresh meeting and speech server before each test of the calling file, and closes both
 * after it. Its tests wait on the wall clock on purpose, so each slow test gets a file of its own
 * and Vitest runs the files in parallel.
 */
export function useSpeechMeeting(): SpeechMeeting {
  let server: SpeechServer
  let track: SpeechTrack
  const meeting: SpeechMeeting = {
    get server() {
      return server
    },
    get track() {
      return track
    },
    reachable: true,
    opened: 0,
    events: [],
    chunks: 0,
    speak(seconds) {
      for (let i = 0; i < seconds * 4; i += 1) {
        track.push(
          new Int16Array(CHUNK_SAMPLES).fill(LOUD + meeting.chunks),
          meeting.chunks * CHUNK_MS
        )
        meeting.chunks += 1
      }
    },
    async keepQuiet(seconds) {
      const until = meeting.chunks + seconds * 4
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          track.push(new Int16Array(CHUNK_SAMPLES), meeting.chunks * CHUNK_MS)
          meeting.chunks += 1
          if (meeting.chunks < until) return
          clearInterval(timer)
          resolve()
        }, CHUNK_MS)
      })
    },
    heard(session) {
      const { samples } = server.sessions[session]
      return Array.from(
        { length: samples.length / CHUNK_SAMPLES },
        (_, i) => samples[i * CHUNK_SAMPLES] - LOUD
      )
    },
  }

  beforeEach(async () => {
    server = await SpeechServer.listen()
    meeting.reachable = true
    meeting.opened = 0
    meeting.events = []
    meeting.chunks = 0
    track = new SpeechTrack({
      track: 'me',
      openSession: async () => {
        if (!meeting.reachable) return { retryAfterMs: null }
        meeting.opened += 1
        return {
          protocol: 'elevenlabs-realtime',
          url: server.url,
          sampleRate: 16_000,
          maxDurationMs: 900_000,
        }
      },
      connect: connectSpeech,
      emit: (event) => meeting.events.push(event),
      keyterms: () => null,
    })
  })

  afterEach(async () => {
    await track.finish()
    await server.close()
  })

  return meeting
}
