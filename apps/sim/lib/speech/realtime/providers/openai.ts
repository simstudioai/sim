import { sha256Hex } from '@sim/security/hash'
import type { SpeechSession } from '@sim/speech-protocol'
import { z } from 'zod'
import { getRotatingApiKey } from '@/lib/core/config/api-keys'
import { env } from '@/lib/core/config/env'
import { isModelProviderAllowlisted } from '@/lib/core/config/model-providers'
import { SpeechTokenError } from '@/lib/speech/realtime/errors'
import { requestSpeechCredential } from '@/lib/speech/realtime/provider-request'
import type { RealtimeSpeechAdapter, RealtimeSpeechRequest } from '@/lib/speech/realtime/types'

const DEFAULT_MODEL = 'gpt-4o-mini-transcribe'
/**
 * The models a session may run on: the ones that take server VAD, which ends a line at each pause
 * the way the recorder expects (`gpt-live-transcribe` and `gpt-realtime-whisper` need the client
 * to end every turn).
 */
const MODELS = new Set([DEFAULT_MODEL, 'gpt-4o-mini-transcribe-2025-12-15', 'gpt-4o-transcribe'])

const CLIENT_SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets'
/** `intent=transcription` matches the session type the client secret already carries. */
const REALTIME_URL = 'wss://api.openai.com/v1/realtime?intent=transcription'
/** Realtime transcription takes PCM16 at 24 kHz only. */
const SAMPLE_RATE = 24_000
/** OpenAI ends a Realtime session after an hour. */
const MAX_SESSION_MS = 60 * 60_000
/**
 * The secret only lets a session start, and the client connects as soon as it has it, so a minute
 * is plenty; a session that started runs on past it.
 */
const CLIENT_SECRET_TTL_SECONDS = 60
/** Ends a line at a pause: half a second in a meeting, so a line is one turn; a second when dictating. */
const SILENCE_MS = { meeting: 500, dictation: 1_000 } as const

function apiKey(): string | null {
  if (env.OPENAI_API_KEY) return env.OPENAI_API_KEY
  try {
    return getRotatingApiKey('openai')
  } catch {
    return null
  }
}

function model(): string {
  return env.OPENAI_SPEECH_TO_TEXT_MODEL || DEFAULT_MODEL
}

/**
 * Mints a client secret for one transcription session, configured here in full: the client only
 * streams sound into it. OpenAI's realtime transcription has no speaker labels, so `diarize` is
 * not honored.
 */
async function createSession({
  purpose,
  maxMs,
  userId,
}: RealtimeSpeechRequest): Promise<SpeechSession> {
  const key = apiKey()
  if (!key) throw new SpeechTokenError('unconfigured', 'Speech-to-text service is not configured')
  const { value } = await requestSpeechCredential({
    provider: 'openai',
    url: CLIENT_SECRETS_URL,
    init: {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'OpenAI-Safety-Identifier': sha256Hex(userId),
      },
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: CLIENT_SECRET_TTL_SECONDS },
        session: {
          type: 'transcription',
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: SAMPLE_RATE },
              transcription: { model: model() },
              turn_detection: { type: 'server_vad', silence_duration_ms: SILENCE_MS[purpose] },
            },
          },
        },
      }),
    },
    schema: z.object({ value: z.string().min(1) }),
  })
  return {
    protocol: 'openai-realtime',
    url: REALTIME_URL,
    /** How a browser WebSocket, which cannot set headers, hands OpenAI an ephemeral key. */
    subprotocols: ['realtime', `openai-insecure-api-key.${value}`],
    sampleRate: SAMPLE_RATE,
    maxDurationMs: Math.min(maxMs, MAX_SESSION_MS),
  }
}

/**
 * OpenAI Realtime transcription, on the deployment's own OpenAI key, and only where
 * `ALLOWED_MODEL_PROVIDERS` lets data go to OpenAI.
 */
export const openAISpeechAdapter: RealtimeSpeechAdapter = {
  protocol: 'openai-realtime',
  isConfigured: () =>
    isModelProviderAllowlisted('openai') && apiKey() !== null && MODELS.has(model()),
  model,
  createSession,
}
