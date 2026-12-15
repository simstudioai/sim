import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MEETING_STT_MODEL } from '@/lib/meetings/constants'
import { ELEVENLABS_WS_URL, SAMPLE_RATE } from '@/lib/speech/config'
import { requestProviderToken } from '@/lib/speech/provider-token'

export type SpeechTrack = 'me' | 'others'

interface SpeechSession {
  protocol: 'elevenlabs-realtime'
  /** Opens one transcription session as it stands; the desktop adds nothing to it. */
  url: string
  sampleRate: typeof SAMPLE_RATE
  /** The provider closes the session after this, so the desktop opens another before then. */
  maxDurationMs: number
}

/** A transcription session for one track, of at most `maxMs`. */
export async function createSpeechSession(
  track: SpeechTrack,
  maxMs: number
): Promise<SpeechSession> {
  const maxSessionSeconds = Math.max(Math.floor(maxMs / 1_000), 1)
  const token = await requestProviderToken({ fetch: outboundFetch, maxSessionSeconds })
  const query = new URLSearchParams({
    model_id: MEETING_STT_MODEL,
    audio_format: `pcm_${SAMPLE_RATE}`,
    commit_strategy: 'vad',
    /**
     * Ends a line at a half-second pause rather than the 1.5 s default, so a line is one person's
     * turn: people seldom pause longer between turns, and diarization labels a line by one voice.
     */
    vad_silence_threshold_secs: '0.5',
    include_timestamps: 'true',
    multilang_mode: 'true',
    /** Has it answer even silence, which is how the desktop knows its sound arrives. */
    keepalive_interval_ms: '3000',
    /** Zero retention: people are told no audio is saved. */
    enable_logging: 'false',
    ...(track === 'others' ? { diarize: 'true' } : {}),
    token,
  })
  return {
    protocol: 'elevenlabs-realtime',
    url: `${ELEVENLABS_WS_URL}?${query}`,
    sampleRate: SAMPLE_RATE,
    maxDurationMs: Math.min(maxSessionSeconds * 1_000, maxMs),
  }
}
