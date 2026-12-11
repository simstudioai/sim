/**
 * One connection to ElevenLabs' realtime speech-to-text. What it should send back was settled by
 * Sim in the URL; this reads those choices from there.
 */
import { isRecordLike } from '@sim/utils/object'
import { MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'

/** Nothing to send for this long means that the meeting was paused. */
const SENDING_GAP_MS = 2_000

export interface SpokenWord {
  text: string
  startMs: number
  endMs: number
  /** False for the spaces between words. */
  spoken: boolean
}

export interface SpeechSegment {
  text: string
  /** Null when the session gives no times. */
  words: SpokenWord[] | null
  /** Names the segment to a later `onSpeaker`; null when the session tells no speakers apart. */
  index: number | null
}

export interface SpeechSessionEvents {
  /** Connected, and ready for sound. */
  onReady(): void
  onPartial(text: string): void
  /** A stretch of speech is settled; its text may be empty. */
  onSegment(segment: SpeechSegment): void
  /** Who spoke a segment, by this session's own name for them. */
  onSpeaker(index: number, speaker: string): void
  /** Two of those names turned out to be one person's. */
  onSpeakersMerged(from: string, to: string): void
  /** Over, for any reason but being closed by its owner. */
  onClosed(): void
}

export interface SpeechConnection {
  /** How much is still waiting to leave, in bytes. It falls only as the network takes it. */
  readonly backlog: number
  /** How long sound has been going out without a break and without any answer; 0 where the session promises none. */
  readonly unansweredMs: number
  sendAudio(samples: Int16Array): void
  /** Settles what has been said so far. */
  commit(): void
  close(): void
}

function base64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

function parseWords(value: unknown): SpokenWord[] | null {
  if (!Array.isArray(value)) return null
  return value.flatMap((word) =>
    isRecordLike(word) &&
    typeof word.text === 'string' &&
    typeof word.start === 'number' &&
    typeof word.end === 'number'
      ? [
          {
            text: word.text,
            startMs: word.start * 1_000,
            endMs: word.end * 1_000,
            spoken: word.type !== 'spacing',
          },
        ]
      : []
  )
}

/** Whoever said most of it; null when nobody was recognized. */
function mainSpeaker(words: unknown): string | null {
  const counts = new Map<string, number>()
  for (const word of Array.isArray(words) ? words : []) {
    if (!isRecordLike(word) || word.type === 'spacing' || typeof word.speaker_id !== 'string') {
      continue
    }
    counts.set(word.speaker_id, (counts.get(word.speaker_id) ?? 0) + 1)
  }
  const [main] = [...counts].sort(([, a], [, b]) => b - a)
  return main?.[0] ?? null
}

export function connectSpeech(url: string, events: SpeechSessionEvents): SpeechConnection {
  const choices = new URL(url).searchParams
  const timed = choices.get('include_timestamps') === 'true'
  /** It answers all sound it is sent, even silence, so one that does not has gone away. */
  const answers = choices.has('keepalive_interval_ms')
  const socket = new WebSocket(url)
  let closed = false
  let unansweredSince: number | null = null
  let lastSentAt = 0
  /** Settled, but with its times still to come. */
  let untimed: SpeechSegment | null = null

  function settle(segment: SpeechSegment | null): void {
    untimed = null
    if (segment) events.onSegment(segment)
  }

  function close(): void {
    closed = true
    socket.close()
  }

  function fail(): void {
    if (closed) return
    settle(untimed)
    close()
    events.onClosed()
  }

  function receive(message: Record<string, unknown>): void {
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    const index = Number.isInteger(message.segment_index) ? Number(message.segment_index) : null
    switch (message.message_type) {
      case 'session_started':
        events.onReady()
        break
      case 'partial_transcript':
        if (text) events.onPartial(text)
        break
      case 'committed_transcript':
        settle(untimed)
        if (timed) untimed = { text, words: null, index }
        else settle({ text, words: null, index })
        break
      case 'committed_transcript_with_timestamps':
        // Without `include_timestamps` it still comes for language detection, after its double.
        if (timed) {
          settle({ text, words: parseWords(message.words), index: untimed?.index ?? index })
        }
        break
      case 'diarized_transcript': {
        const speaker = mainSpeaker(message.words)
        if (index !== null && speaker) events.onSpeaker(index, speaker)
        break
      }
      case 'speakers_merged': {
        const { from_speaker_id: from, to_speaker_id: to } = message
        if (typeof from === 'string' && typeof to === 'string') events.onSpeakersMerged(from, to)
        break
      }
    }
  }

  function send(samples: Int16Array, commit: boolean): void {
    if (socket.readyState !== WebSocket.OPEN) return
    socket.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: base64(samples),
        sample_rate: MEETING_SAMPLE_RATE,
        commit,
      })
    )
  }

  // An error message is always followed by the close that this acts on.
  socket.onclose = fail
  socket.onmessage = ({ data }) => {
    if (closed) return
    unansweredSince = null
    let message: unknown
    try {
      message = JSON.parse(String(data))
    } catch {
      fail()
      return
    }
    if (isRecordLike(message)) receive(message)
  }

  /** All was sent, a while ago. It is answered a second at a time, so the end of it waits. */
  function paused(): boolean {
    return socket.bufferedAmount === 0 && performance.now() - lastSentAt > SENDING_GAP_MS
  }

  return {
    get backlog() {
      return socket.bufferedAmount
    },
    get unansweredMs() {
      return unansweredSince === null || paused() ? 0 : performance.now() - unansweredSince
    },
    sendAudio(samples) {
      const now = performance.now()
      if (paused()) unansweredSince = null
      if (answers) unansweredSince ??= now
      lastSentAt = now
      send(samples, false)
    },
    commit: () => send(new Int16Array(0), true),
    close() {
      if (closed) return
      // A line waiting for its times is no less settled for them not coming.
      settle(untimed)
      close()
    },
  }
}
