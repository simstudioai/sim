import { isRecordLike } from '@sim/utils/object'
import { createAnswerClock, mainSpeaker } from './answers'
import { pcmToBase64 } from './pcm'
import { openProviderSocket } from './socket'
import type {
  SpeakerStats,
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

/** The names a `speaker_names` message gives, by speaker id; null when it gives none. */
function parseSpeakerNames(value: unknown): Map<string, string> | null {
  if (!isRecordLike(value)) return null
  const names = new Map<string, string>()
  for (const [speaker, name] of Object.entries(value)) {
    if (typeof name === 'string' && name.trim()) names.set(speaker, name.trim())
  }
  return names.size > 0 ? names : null
}

const sameTerms = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((term, i) => term === b[i])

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
  const diarized = choices.get('diarize') === 'true'
  /** The key terms it listens for now: those it opened with, until others are sent. */
  let keyterms = choices.getAll('keyterms')
  /** Settled, but with its times still to come. */
  let untimed: SpeechSegment | null = null
  /** The highest index of a segment reported. */
  let lastReported = -1
  /**
   * Speakers told before their segment, by its index. A `diarized_transcript` never waits for the
   * segment's times, so it may come first; reported out of order, it would name nothing.
   */
  const early = new Map<number, string | null>()
  const speakerStats: SpeakerStats = { segments: 0, told: 0, unrecognized: 0, early: 0 }

  function settle(segment: SpeechSegment | null): void {
    untimed = null
    if (!segment) return
    events.onSegment(segment)
    if (segment.index === null) return
    speakerStats.segments += 1
    lastReported = Math.max(lastReported, segment.index)
    for (const [index, speaker] of early) {
      if (index > lastReported) continue
      early.delete(index)
      events.onSpeaker?.(index, speaker)
    }
  }

  function receive(message: Record<string, unknown>): void {
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    const index =
      diarized && Number.isInteger(message.segment_index) ? Number(message.segment_index) : null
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
        if (index === null) break
        const speaker = speakerOf(message.words)
        speakerStats.told += 1
        if (speaker === null) speakerStats.unrecognized += 1
        if (index > lastReported) {
          speakerStats.early += 1
          early.set(index, speaker)
        } else {
          events.onSpeaker?.(index, speaker)
        }
        break
      }
      case 'speakers_merged': {
        const { from_speaker_id: from, to_speaker_id: to } = message
        if (typeof from !== 'string' || typeof to !== 'string') break
        // Told after the merge, a speaker held back would be taken for someone new.
        for (const [heldFor, speaker] of early) {
          if (speaker === from) early.set(heldFor, to)
        }
        events.onSpeakersMerged?.(from, to)
        break
      }
      case 'speaker_names': {
        const names = parseSpeakerNames(message.speaker_names)
        if (names) events.onSpeakerNames?.(names)
        break
      }
      case 'keyterms_update_rejected':
        if (typeof message.reason === 'string') events.onKeytermsRejected?.(message.reason)
        break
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
    ...(diarized ? { speakerStats } : {}),
    sendAudio(samples) {
      clock.sent(samples)
      send(samples, false)
    },
    flush: commit,
    end: commit,
    updateKeyterms(terms) {
      if (!connection.open || sameTerms(terms, keyterms)) return
      keyterms = [...terms]
      socket.send(JSON.stringify({ message_type: 'update_keyterms', keyterms }))
    },
    close() {
      if (connection.closed) return
      // A line waiting for its times is no less settled for them not coming.
      settle(untimed)
      connection.close()
    },
  }
}
