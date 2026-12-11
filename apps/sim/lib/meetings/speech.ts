import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MEETING_STT_MODEL } from '@/lib/meetings/constants'
import { ELEVENLABS_WS_URL, SAMPLE_RATE } from '@/lib/speech/config'
import { requestProviderToken } from '@/lib/speech/provider-token'

export type SpeechTrack = 'me' | 'others'

export interface SpeechSession {
  protocol: 'elevenlabs-realtime'
  /** Opens one transcription session as it stands; the desktop adds nothing to it. */
  url: string
  sampleRate: typeof SAMPLE_RATE
}

/** A transcription session for one track, which the provider closes after `maxSeconds`. */
export async function createSpeechSession(
  track: SpeechTrack,
  maxSeconds: number
): Promise<SpeechSession> {
  const token = await requestProviderToken({ fetch: outboundFetch, maxSessionSeconds: maxSeconds })
  const query = new URLSearchParams({
    model_id: MEETING_STT_MODEL,
    audio_format: `pcm_${SAMPLE_RATE}`,
    commit_strategy: 'vad',
    include_timestamps: 'true',
    multilang_mode: 'true',
    /** Zero retention: people are told no audio is saved. */
    enable_logging: 'false',
    ...(track === 'others' ? { diarize: 'true' } : {}),
    token,
  })
  return {
    protocol: 'elevenlabs-realtime',
    url: `${ELEVENLABS_WS_URL}?${query}`,
    sampleRate: SAMPLE_RATE,
  }
}
