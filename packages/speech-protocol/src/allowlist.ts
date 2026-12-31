import { isRecordLike } from '@sim/utils/object'
import { AWS_REGION_PATTERN, TRANSCRIBE_STREAMING_PORT } from './hosts'
import { SPEECH_PROTOCOLS, type SpeechProtocol, type SpeechSession } from './types'

/** Amazon Transcribe's streaming hostname in any Region, as `transcribeStreamingHost` builds it. */
const TRANSCRIBE_HOST = new RegExp(
  `^transcribestreaming\\.${AWS_REGION_PATTERN.source.slice(1, -1)}\\.amazonaws\\.com$`
)

/** What each protocol's sessions look like, and the only hosts they may go to. */
const PROTOCOLS: Record<
  SpeechProtocol,
  { sampleRate: SpeechSession['sampleRate']; allows(url: URL): boolean }
> = {
  'elevenlabs-realtime': {
    sampleRate: 16_000,
    allows: (url) => url.hostname.endsWith('.elevenlabs.io'),
  },
  'openai-realtime': {
    sampleRate: 24_000,
    allows: (url) => url.hostname === 'api.openai.com' && url.port === '',
  },
  'aws-transcribe': {
    sampleRate: 16_000,
    allows: (url) =>
      TRANSCRIBE_HOST.test(url.hostname) &&
      (url.port === '' || url.port === String(TRANSCRIBE_STREAMING_PORT)),
  },
}

const isProtocol = (value: unknown): value is SpeechProtocol =>
  SPEECH_PROTOCOLS.some((protocol) => protocol === value)

function parseSecureUrl(url: string): URL | null {
  if (!URL.canParse(url)) return null
  const parsed = new URL(url)
  return parsed.protocol === 'wss:' && !parsed.username && !parsed.password ? parsed : null
}

/**
 * A session as its protocol shapes it, going to its own provider's servers and nowhere else, or
 * null. Every client checks a session from Sim with this before sending it any sound.
 */
export function parseSpeechSession(value: unknown): SpeechSession | null {
  if (!isRecordLike(value) || !isProtocol(value.protocol)) return null
  const { protocol, url, sampleRate, maxDurationMs, subprotocols } = value
  const shape = PROTOCOLS[protocol]
  if (typeof url !== 'string' || typeof maxDurationMs !== 'number' || maxDurationMs <= 0) {
    return null
  }
  const parsed = parseSecureUrl(url)
  if (!parsed || !shape.allows(parsed) || sampleRate !== shape.sampleRate) return null
  if (protocol === 'openai-realtime') {
    const valid =
      Array.isArray(subprotocols) &&
      subprotocols.length > 0 &&
      subprotocols.every((item) => typeof item === 'string')
    return valid ? { protocol, url, sampleRate: 24_000, maxDurationMs, subprotocols } : null
  }
  if (subprotocols !== undefined) return null
  return { protocol, url, sampleRate: 16_000, maxDurationMs }
}

/** Whether a URL is one some speech-to-text provider's sessions may open. */
export function isSpeechProviderUrl(url: string): boolean {
  const parsed = parseSecureUrl(url)
  return parsed !== null && SPEECH_PROTOCOLS.some((protocol) => PROTOCOLS[protocol].allows(parsed))
}
