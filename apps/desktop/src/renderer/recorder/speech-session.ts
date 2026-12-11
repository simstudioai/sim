/**
 * One connection to ElevenLabs' realtime speech-to-text. What it should send back was settled by
 * Sim in the URL; this reads those choices from there.
 */
import { isRecordLike } from '@sim/utils/object'
import { MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'

/** More sound waiting to leave than a few seconds of it means the connection is dead. */
const MAX_BUFFERED_BYTES = 256 * 1024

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
  onSpeaker(index: number, speakerLabel: string): void
  /** Over, for any reason but being closed by its owner. */
  onClosed(): void
}

export interface SpeechConnection {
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

/** Whoever said most of it, as "Speaker 1"; null when nobody was recognized. */
function mainSpeaker(words: unknown): string | null {
  const counts = new Map<string, number>()
  for (const word of Array.isArray(words) ? words : []) {
    if (!isRecordLike(word) || word.type === 'spacing' || typeof word.speaker_id !== 'string') {
      continue
    }
    counts.set(word.speaker_id, (counts.get(word.speaker_id) ?? 0) + 1)
  }
  const [main] = [...counts].sort(([, a], [, b]) => b - a)
  const number = main && /^speaker_(\d{1,2})$/.exec(main[0])?.[1]
  return number ? `Speaker ${Number(number) + 1}` : null
}

export function connectSpeech(url: string, events: SpeechSessionEvents): SpeechConnection {
  const timed = new URL(url).searchParams.get('include_timestamps') === 'true'
  const socket = new WebSocket(url)
  let closed = false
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
        const speakerLabel = mainSpeaker(message.words)
        if (index !== null && speakerLabel) events.onSpeaker(index, speakerLabel)
        break
      }
    }
  }

  function send(samples: Int16Array, commit: boolean): void {
    if (socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      fail()
      return
    }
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
    try {
      const message: unknown = JSON.parse(String(data))
      if (isRecordLike(message)) receive(message)
    } catch {
      fail()
    }
  }

  return {
    sendAudio: (samples) => send(samples, false),
    commit: () => send(new Int16Array(0), true),
    close,
  }
}
