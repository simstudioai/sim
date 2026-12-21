/** The wire protocols a speech-to-text session can speak, one per provider. */
export const SPEECH_PROTOCOLS = [
  'elevenlabs-realtime',
  'openai-realtime',
  'aws-transcribe',
] as const

export type SpeechProtocol = (typeof SPEECH_PROTOCOLS)[number]

/** What every caller hands `sendAudio`: mono PCM16 at this rate, whatever the provider takes. */
export const SPEECH_INPUT_SAMPLE_RATE = 16_000

interface SpeechSessionBase {
  /** Usable once, and only for a short while. */
  url: string
  /** The provider or Sim ends the session after this long, so open another before then. */
  maxDurationMs: number
}

/**
 * A speech-to-text session Sim opened for a client. It is complete as it stands: the client adds
 * nothing to it, and never builds credentials of its own. `sampleRate` is the rate the provider
 * takes; the connection converts what it is sent to it.
 */
export type SpeechSession =
  | (SpeechSessionBase & {
      protocol: 'elevenlabs-realtime' | 'aws-transcribe'
      sampleRate: 16_000
      subprotocols?: undefined
    })
  | (SpeechSessionBase & {
      protocol: 'openai-realtime'
      sampleRate: 24_000
      /** WebSocket subprotocols that carry the ephemeral key, which a browser cannot send as a header. */
      subprotocols: string[]
    })

export interface SpokenWord {
  text: string
  startMs: number
  endMs: number
  /** False for the spaces and punctuation between words. */
  spoken: boolean
}

export interface SpeechSegment {
  text: string
  /** Null when the session gives no times. */
  words: SpokenWord[] | null
  /**
   * Names the segment to the one `onSpeaker` that follows it unless the session ends first, so a
   * caller can wait for who spoke it; null when the session tells no speakers apart.
   */
  index: number | null
  /** Where it lies in the session's sound, in milliseconds, when the session says without words. */
  startMs?: number
  endMs?: number
}

export interface SpeechSessionEvents {
  /**
   * Whether the caller sends unsettled sound again to its next session after a failure. When it
   * does, a failure holds back finished segments behind one still missing, so their sound is kept;
   * otherwise a failure reports every finished segment, since nothing would hear them again.
   */
  readonly replaysUnsettled?: boolean
  /** Connected, and ready for sound. */
  onReady(): void
  onPartial(text: string): void
  /** A stretch of speech is settled; its text may be empty. */
  onSegment(segment: SpeechSegment): void
  /**
   * Who spoke a segment, by this session's own name for them; null when nobody was recognized. Each
   * segment with an index has one, told after the segment itself.
   */
  onSpeaker?(index: number, speaker: string | null): void
  /** Two of those names turned out to be one person's. */
  onSpeakersMerged?(from: string, to: string): void
  /**
   * What the speakers named so far are called, as the session made out from what was said, by its
   * own names for them. Given whole each time it changes; speakers never named are not in it.
   */
  onSpeakerNames?(names: ReadonlyMap<string, string>): void
  /** The provider kept the key terms it had, refusing new ones for this reason. */
  onKeytermsRejected?(reason: string): void
  /** Over, for any reason but being closed or ended by its owner. */
  onClosed(): void
}

/** How speakers were told apart over a session, to see how well that went. */
export interface SpeakerStats {
  /** Lines reported with an index, each of which is owed a speaker. */
  segments: number
  /** Segments the session said who spoke, recognized or not. */
  told: number
  /** Of those, the ones it recognized nobody in. */
  unrecognized: number
  /** Of those, the ones it told of before the segment itself had settled. */
  early: number
  /** Segments split into several lines, where the speaker changed. */
  split: number
  /** Segments reported whole, before who spoke them came. */
  late: number
}

/** An open session from `connectSpeech`: send sound in, `flush` or `end` to settle it, `close` to drop it. */
export interface SpeechConnection {
  /** How much is still waiting to leave, in bytes. It falls only as the network takes it. */
  readonly backlog: number
  /** How long sound owed an answer has gone without one; 0 where the session promises none. */
  readonly unansweredMs: number
  /** Present where speakers are told after their segments, to log how that went; nothing more. */
  readonly speakerStats?: SpeakerStats
  /** Mono PCM16 at {@link SPEECH_INPUT_SAMPLE_RATE}. */
  sendAudio(samples: Int16Array): void
  /**
   * Has the session listen for these words from its next segment on, in place of those it opened
   * with or was last given; nothing is sent when they are the same. Absent where the provider
   * cannot change them mid-session.
   */
  updateKeyterms?(terms: readonly string[]): void
  /** Settles what has been said so far, and goes on; does nothing where the provider cannot. */
  flush(): void
  /**
   * Settles everything, for a session about to be closed: the last segments still arrive, and a
   * close the provider makes after it is no failure.
   */
  end(): void
  close(): void
}
