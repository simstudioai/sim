import { toRecord } from '@sim/utils/object'
import { createResampler, pcmToBase64 } from './pcm'
import { openProviderSocket } from './socket'
import {
  SPEECH_INPUT_SAMPLE_RATE,
  type SpeechConnection,
  type SpeechSession,
  type SpeechSessionEvents,
} from './types'

/** Committing with too little sound buffered is refused, and harms nothing. */
const HARMLESS_ERRORS = new Set(['input_audio_buffer_commit_empty'])
/**
 * How often, while sound goes out, the session is asked something it always answers. OpenAI says
 * nothing while one turn goes on, so without it a dead socket looks like a long turn.
 */
const PROBE_EVERY_MS = 3_000
/**
 * The question: a `session.update` naming only the session's type, which changes nothing (only
 * fields present are updated) and is answered by `session.updated`. Its `event_id` comes back on
 * an error about it, which is then no reason to give the session up.
 */
const PROBE_ID = 'sim-liveness'
/** A committed turn, in the order turns were spoken; `text` once its transcript is in. */
interface Turn {
  id: string
  text: string | null
}

/** Where a turn lies in the session's sound, by OpenAI's voice detection, in milliseconds. */
interface TurnBounds {
  startMs?: number
  endMs?: number
}

const milliseconds = (value: unknown) => (typeof value === 'number' ? value : undefined)

/**
 * One connection to an OpenAI Realtime transcription session. Sim configured the session (model,
 * 24 kHz PCM16 input, server VAD) when it minted the client secret, which comes in the
 * subprotocols; this only streams sound and reads transcripts back.
 */
export function connectOpenAI(
  session: SpeechSession,
  events: SpeechSessionEvents
): SpeechConnection {
  const resample = createResampler(SPEECH_INPUT_SAMPLE_RATE, session.sampleRate)
  /** What each turn has said so far, by its item, until it completes. */
  const partials = new Map<string, string>()
  /**
   * Turns committed and not yet reported. Transcripts of different turns may complete out of
   * order, so each waits for the turns before it.
   */
  const turns: Turn[] = []
  const bounds = new Map<string, TurnBounds>()
  let ready = false
  /** Since when OpenAI owes an answer to a probe; any message it sends answers it. */
  let owedSince: number | null = null
  let probedAt = Number.NEGATIVE_INFINITY

  /** Asks the session something it always answers, unless it already owes an answer. */
  function probe(): void {
    const now = performance.now()
    if (owedSince !== null || now - probedAt < PROBE_EVERY_MS) return
    probedAt = now
    owedSince = now
    send({ type: 'session.update', event_id: PROBE_ID, session: { type: 'transcription' } })
  }

  function send(event: Record<string, unknown>): void {
    if (connection.open) connection.socket.send(JSON.stringify(event))
  }

  /** Places a committed turn after the one OpenAI says precedes it. */
  function committed(id: string, previousId: unknown): void {
    if (turns.some((turn) => turn.id === id)) return
    const after = turns.findIndex((turn) => turn.id === previousId)
    turns.splice(after === -1 ? turns.length : after + 1, 0, { id, text: null })
  }

  function segment(id: string, text: string): void {
    const { startMs, endMs } = bounds.get(id) ?? {}
    bounds.delete(id)
    events.onSegment({
      text,
      words: null,
      index: null,
      ...(startMs !== undefined && endMs !== undefined ? { startMs, endMs } : {}),
    })
  }

  /** Reports finished turns in order, up to the first still being transcribed. */
  function report(): void {
    while (turns[0]?.text != null) {
      const turn = turns.shift()
      if (turn?.text != null) segment(turn.id, turn.text)
    }
  }

  /** Reports every finished turn, past any still missing, for a session its owner closes. */
  function reportFinished(): void {
    for (const turn of turns) {
      if (turn.text !== null) segment(turn.id, turn.text)
    }
    turns.length = 0
  }

  function finished(id: string, text: string): void {
    partials.delete(id)
    const turn = turns.find((candidate) => candidate.id === id)
    if (turn) {
      turn.text = text
      report()
    } else {
      segment(id, text)
    }
  }

  function receive(message: Record<string, unknown>): void {
    const itemId = typeof message.item_id === 'string' ? message.item_id : ''
    switch (message.type) {
      case 'session.created':
      case 'transcription_session.created':
        if (!ready) {
          ready = true
          events.onReady()
        }
        break
      case 'input_audio_buffer.speech_started':
        bounds.set(itemId, { startMs: milliseconds(message.audio_start_ms) })
        break
      case 'input_audio_buffer.speech_stopped':
        bounds.set(itemId, { ...bounds.get(itemId), endMs: milliseconds(message.audio_end_ms) })
        break
      case 'input_audio_buffer.committed':
        if (itemId) committed(itemId, message.previous_item_id)
        break
      case 'conversation.item.input_audio_transcription.delta': {
        if (typeof message.delta !== 'string') break
        const text = (partials.get(itemId) ?? '') + message.delta
        partials.set(itemId, text)
        if (text.trim()) events.onPartial(text.trim())
        break
      }
      case 'conversation.item.input_audio_transcription.completed':
        finished(itemId, typeof message.transcript === 'string' ? message.transcript.trim() : '')
        break
      case 'conversation.item.input_audio_transcription.failed':
        // The turn is over all the same, with nothing to show for it.
        finished(itemId, '')
        break
      case 'error': {
        const error = toRecord(message.error)
        const harmless =
          error.event_id === PROBE_ID ||
          (typeof error.code === 'string' && HARMLESS_ERRORS.has(error.code))
        if (!harmless) connection.fail()
        break
      }
    }
  }

  const connection = openProviderSocket(session, events, {
    beforeFail: events.replaysUnsettled ? undefined : reportFinished,
    onMessage(message) {
      owedSince = null
      if (message instanceof ArrayBuffer) connection.fail()
      else receive(message)
    },
  })

  const commit = () => send({ type: 'input_audio_buffer.commit' })
  return {
    get backlog() {
      return connection.socket.bufferedAmount
    },
    get unansweredMs() {
      return owedSince === null ? 0 : performance.now() - owedSince
    },
    sendAudio(samples) {
      const audio = resample(samples)
      if (audio.length === 0 || !connection.open) return
      send({ type: 'input_audio_buffer.append', audio: pcmToBase64(audio) })
      probe()
    },
    flush: commit,
    end: commit,
    close() {
      if (connection.closed) return
      reportFinished()
      connection.close()
    },
  }
}
