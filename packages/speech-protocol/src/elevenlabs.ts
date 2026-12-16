import { isRecordLike } from '@sim/utils/object'
import { createAnswerClock, mainSpeaker } from './answers'
import { pcmToBase64 } from './pcm'
import { openProviderSocket } from './socket'
import type {
  SpeechConnection,
  SpeechSegment,
  SpeechSession,
  SpeechSessionEvents,
  SpokenWord,
} from './types'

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

/** Who said most of it, by the speaker ids of its spoken words; null when nobody was recognized. */
function speakerOf(words: unknown): string | null {
  return mainSpeaker(
    (Array.isArray(words) ? words : []).flatMap((word) =>
      isRecordLike(word) && word.type !== 'spacing' && typeof word.speaker_id === 'string'
        ? [word.speaker_id]
        : []
    )
  )
}

/**
 * One connection to ElevenLabs' realtime speech-to-text. What it should send back was settled by
 * Sim in the URL; this reads those choices from there.
 */
export function connectElevenLabs(
  session: SpeechSession,
  events: SpeechSessionEvents
): SpeechConnection {
  const choices = new URL(session.url).searchParams
  const timed = choices.get('include_timestamps') === 'true'
  /** Settled, but with its times still to come. */
  let untimed: SpeechSegment | null = null

  function settle(segment: SpeechSegment | null): void {
    untimed = null
    if (segment) events.onSegment(segment)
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
        const speaker = speakerOf(message.words)
        if (index !== null && speaker) events.onSpeaker?.(index, speaker)
        break
      }
      case 'speakers_merged': {
        const { from_speaker_id: from, to_speaker_id: to } = message
        if (typeof from === 'string' && typeof to === 'string') events.onSpeakersMerged?.(from, to)
        break
      }
    }
  }

  /** It answers all sound it is sent, even silence, so one that does not has gone away. */
  const clock = createAnswerClock(
    () => connection.socket.bufferedAmount,
    choices.has('keepalive_interval_ms') ? 'all' : 'none'
  )
  // An error message is always followed by the close that this acts on.
  const connection = openProviderSocket(session, events, {
    onMessage(message) {
      clock.answered()
      if (!(message instanceof ArrayBuffer)) receive(message)
    },
    beforeFail: () => settle(untimed),
  })
  const { socket } = connection

  function send(samples: Int16Array, commit: boolean): void {
    if (!connection.open) return
    socket.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: pcmToBase64(samples),
        sample_rate: session.sampleRate,
        commit,
      })
    )
  }

  const commit = () => send(new Int16Array(0), true)
  return {
    get backlog() {
      return socket.bufferedAmount
    },
    get unansweredMs() {
      return clock.unansweredMs
    },
    sendAudio(samples) {
      clock.sent(samples)
      send(samples, false)
    },
    flush: commit,
    end: commit,
    close() {
      if (connection.closed) return
      // A line waiting for its times is no less settled for them not coming.
      settle(untimed)
      connection.close()
    },
  }
}
