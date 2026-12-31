import { isRecordLike } from '@sim/utils/object'
import { EventStreamCodec, type MessageHeaders } from '@smithy/core/event-streams'
import { createAnswerClock, mainSpeaker } from './answers'
import { createResampler } from './pcm'
import { openProviderSocket } from './socket'
import {
  SPEECH_INPUT_SAMPLE_RATE,
  type SpeechConnection,
  type SpeechSession,
  type SpeechSessionEvents,
  type SpokenWord,
} from './types'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const codec = new EventStreamCodec(
  (bytes) => decoder.decode(bytes),
  (text) => encoder.encode(text)
)

const AUDIO_HEADERS: MessageHeaders = {
  ':message-type': { type: 'string', value: 'event' },
  ':event-type': { type: 'string', value: 'AudioEvent' },
  ':content-type': { type: 'string', value: 'application/octet-stream' },
}

/** One chunk of sound as an `AudioEvent`; an empty one ends the stream. */
function audioEvent(audio: Int16Array): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength)
  // A copy the WebSocket types accept, since the codec does not say its buffer is not shared.
  return new Uint8Array(codec.encode({ headers: AUDIO_HEADERS, body }))
}

function header(headers: MessageHeaders, name: string): string | undefined {
  const value = headers[name]
  return value?.type === 'string' ? value.value : undefined
}

interface TranscribeItem {
  Content?: unknown
  Type?: unknown
  StartTime?: unknown
  EndTime?: unknown
  Speaker?: unknown
}

function itemsOf(alternative: unknown): TranscribeItem[] {
  if (!isRecordLike(alternative) || !Array.isArray(alternative.Items)) return []
  return alternative.Items.filter(isRecordLike)
}

/** Spaces go between spoken words and none before punctuation, so the words rebuild the text. */
function wordsOf(items: TranscribeItem[]): SpokenWord[] | null {
  const words: SpokenWord[] = []
  let lastEndMs = 0
  for (const item of items) {
    if (typeof item.Content !== 'string') continue
    const startMs = typeof item.StartTime === 'number' ? item.StartTime * 1_000 : lastEndMs
    const endMs = typeof item.EndTime === 'number' ? item.EndTime * 1_000 : startMs
    const spoken = item.Type === 'pronunciation'
    if (spoken && words.length > 0) {
      words.push({ text: ' ', startMs, endMs: startMs, spoken: false })
    }
    words.push({ text: item.Content, startMs, endMs, spoken })
    lastEndMs = endMs
  }
  return words.length > 0 ? words : null
}

/**
 * Who said most of it, named as ElevenLabs names speakers (`speaker_0`), or null when the session
 * tells no speakers apart. Transcribe streaming labels them `0`, `1`… (`spk_0` in batch).
 */
function speakerOf(items: TranscribeItem[]): string | null {
  const main = mainSpeaker(
    items.flatMap((item) =>
      item.Type === 'pronunciation' && typeof item.Speaker === 'string' ? [item.Speaker] : []
    )
  )
  return main === null ? null : `speaker_${main.replace(/^spk_/, '')}`
}

/**
 * One connection to Amazon Transcribe streaming, over the SigV4-presigned WebSocket URL Sim made.
 * Sound goes out as event stream `AudioEvent`s of PCM16 at the session's rate; `TranscriptEvent`s
 * come back, partial ones as they are heard and a final one per settled stretch of speech.
 */
export function connectTranscribe(
  session: SpeechSession,
  events: SpeechSessionEvents
): SpeechConnection {
  const resample = createResampler(SPEECH_INPUT_SAMPLE_RATE, session.sampleRate)
  const clock = createAnswerClock(() => connection.socket.bufferedAmount, 'speech')
  /** The stream was ended on purpose, so the close that follows its last results is expected. */
  let ending = false
  let segments = 0

  function receiveTranscript(transcript: unknown): void {
    const results =
      isRecordLike(transcript) && Array.isArray(transcript.Results) ? transcript.Results : []
    for (const result of results) {
      if (!isRecordLike(result) || !Array.isArray(result.Alternatives)) continue
      const [alternative] = result.Alternatives
      const text =
        isRecordLike(alternative) && typeof alternative.Transcript === 'string'
          ? alternative.Transcript.trim()
          : ''
      if (result.IsPartial === true) {
        if (text) events.onPartial(text)
        continue
      }
      const items = itemsOf(alternative)
      const speaker = speakerOf(items)
      const index = speaker === null ? null : segments++
      events.onSegment({ text, words: wordsOf(items), index })
      if (index !== null && speaker !== null) events.onSpeaker?.(index, speaker)
    }
  }

  function receive(data: ArrayBuffer): void {
    let headers: MessageHeaders
    let body: unknown
    try {
      const message = codec.decode(new Uint8Array(data))
      headers = message.headers
      body = JSON.parse(decoder.decode(message.body))
    } catch {
      connection.fail()
      return
    }
    // An exception is the last message before Transcribe closes the stream.
    if (header(headers, ':message-type') !== 'event') {
      connection.fail()
      return
    }
    if (header(headers, ':event-type') === 'TranscriptEvent' && isRecordLike(body)) {
      receiveTranscript(body.Transcript)
    }
  }

  const connection = openProviderSocket(session, events, {
    binary: true,
    onMessage(message) {
      clock.answered()
      if (message instanceof ArrayBuffer) receive(message)
      else connection.fail()
    },
    closeExpected: () => ending,
    // Every final result came before the close, so nothing is left being said.
    onExpectedClose: () => events.onSegment({ text: '', words: null, index: null }),
  })
  connection.socket.onopen = () => {
    if (!connection.closed) events.onReady()
  }

  return {
    get backlog() {
      return connection.socket.bufferedAmount
    },
    get unansweredMs() {
      return ending ? 0 : clock.unansweredMs
    },
    sendAudio(samples) {
      const audio = resample(samples)
      // An empty AudioEvent ends the stream, so none goes out while it should go on.
      if (ending || audio.length === 0 || !connection.open) return
      clock.sent(samples)
      connection.socket.send(audioEvent(audio))
    },
    /** Transcribe settles each stretch at its pause by itself, and asking would end the stream. */
    flush() {},
    /** Ends the stream with an empty AudioEvent; Transcribe sends its final results and closes. */
    end() {
      if (ending || connection.closed || !connection.open) return
      ending = true
      connection.socket.send(audioEvent(new Int16Array(0)))
    },
    close() {
      if (!connection.closed) connection.close()
    },
  }
}
