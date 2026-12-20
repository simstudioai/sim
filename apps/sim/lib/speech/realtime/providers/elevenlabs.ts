import type { SpeechSession } from '@sim/speech-protocol'
import { z } from 'zod'
import { env } from '@/lib/core/config/env'
import {
  ELEVENLABS_DICTATION_MODEL,
  ELEVENLABS_MEETING_MODEL,
  ELEVENLABS_MEETING_WITH_KEYTERMS,
} from '@/lib/speech/realtime/catalog'
import { SpeechTokenError } from '@/lib/speech/realtime/errors'
import { requestSpeechCredential } from '@/lib/speech/realtime/provider-request'
import type { RealtimeSpeechAdapter, RealtimeSpeechRequest } from '@/lib/speech/realtime/types'

const ELEVENLABS_WS_URL = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime'
const SAMPLE_RATE = 16_000

const ELEVENLABS_TOKEN_URL = 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe'

/**
 * Asks ElevenLabs for a token that opens one realtime transcription session, of at most
 * `maxSessionSeconds` when given.
 */
async function requestElevenLabsToken(maxSessionSeconds?: number): Promise<string> {
  const apiKey = env.ELEVENLABS_API_KEY
  if (!apiKey?.trim()) {
    throw new SpeechTokenError('unconfigured', 'Speech-to-text service is not configured')
  }
  const url =
    maxSessionSeconds === undefined
      ? ELEVENLABS_TOKEN_URL
      : `${ELEVENLABS_TOKEN_URL}?max_session_duration_seconds=${maxSessionSeconds}`
  const { token } = await requestSpeechCredential({
    provider: 'elevenlabs',
    url,
    init: { method: 'POST', headers: { 'xi-api-key': apiKey } },
    schema: z.object({ token: z.string().min(1) }),
  })
  return token
}

/**
 * A meeting track: one line per turn, with word times, a keepalive the desktop watches, zero
 * retention, the meeting's key terms, and speakers told apart on the other people's track.
 */
async function meetingSession({
  diarize,
  maxMs,
  keyterms = [],
}: RealtimeSpeechRequest): Promise<SpeechSession> {
  const maxSessionSeconds = Math.max(Math.floor(maxMs / 1_000), 1)
  const token = await requestElevenLabsToken(maxSessionSeconds)
  const query = new URLSearchParams({
    model_id: ELEVENLABS_MEETING_MODEL,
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
    /** Names a voice when the conversation does, as an introduction or a greeting. */
    ...(diarize ? { diarize: 'true', infer_speaker_names: 'true' } : {}),
    token,
  })
  for (const term of keyterms) query.append('keyterms', term)
  return {
    protocol: 'elevenlabs-realtime',
    url: `${ELEVENLABS_WS_URL}?${query}`,
    sampleRate: SAMPLE_RATE,
    maxDurationMs: Math.min(maxSessionSeconds * 1_000, maxMs),
  }
}

/** Dictation into a text field: a line at each one-second pause, nothing more. */
async function dictationSession({ maxMs }: RealtimeSpeechRequest): Promise<SpeechSession> {
  const token = await requestElevenLabsToken()
  const query = new URLSearchParams({
    token,
    model_id: ELEVENLABS_DICTATION_MODEL,
    audio_format: `pcm_${SAMPLE_RATE}`,
    commit_strategy: 'vad',
    vad_silence_threshold_secs: '1.0',
  })
  return {
    protocol: 'elevenlabs-realtime',
    url: `${ELEVENLABS_WS_URL}?${query}`,
    sampleRate: SAMPLE_RATE,
    maxDurationMs: maxMs,
  }
}

/** ElevenLabs Scribe realtime, opened by the client with a single-use token in the URL. */
export const elevenLabsSpeechAdapter: RealtimeSpeechAdapter = {
  protocol: 'elevenlabs-realtime',
  isConfigured: () => Boolean(env.ELEVENLABS_API_KEY?.trim()),
  model: (purpose, keyterms = []) => {
    if (purpose === 'dictation') return ELEVENLABS_DICTATION_MODEL
    return keyterms.length > 0 ? ELEVENLABS_MEETING_WITH_KEYTERMS : ELEVENLABS_MEETING_MODEL
  },
  createSession: (request) =>
    request.purpose === 'meeting' ? meetingSession(request) : dictationSession(request),
}
