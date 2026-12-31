import { fromNodeProviderChain } from '@aws-sdk/credential-providers'
import { resolveTranscribeRegion } from '@sim/deployment-config/aws-region'
import { createLogger } from '@sim/logger'
import type { SpeechSession } from '@sim/speech-protocol'
import { TRANSCRIBE_STREAMING_PORT, transcribeStreamingHost } from '@sim/speech-protocol/hosts'
import { getErrorMessage } from '@sim/utils/errors'
import { Sha256 } from '@smithy/core/checksum'
import { SignatureV4 } from '@smithy/signature-v4'
import { getAwsCredentials } from '@/lib/core/config/aws'
import { env } from '@/lib/core/config/env'
import { TRANSCRIBE_STREAMING_MODEL } from '@/lib/speech/realtime/catalog'
import { SpeechTokenError } from '@/lib/speech/realtime/errors'
import type { RealtimeSpeechAdapter, RealtimeSpeechRequest } from '@/lib/speech/realtime/types'

const logger = createLogger('TranscribeSpeech')

const SAMPLE_RATE = 16_000
const PATH = '/stream-transcription-websocket'
/** The longest Transcribe lets a presigned streaming URL wait to be opened. */
const PRESIGN_EXPIRES_SECONDS = 300
/** Transcribe ends a stream after four hours. */
const MAX_STREAM_MS = 4 * 60 * 60_000
const DEFAULT_LANGUAGE_CODE = 'en-US'

let defaultChain: ReturnType<typeof fromNodeProviderChain> | undefined

/** The deployment's own credentials: workload identity on Trigger.dev runs, else the default chain. */
function credentials() {
  const workload = getAwsCredentials()
  if (workload) return workload
  defaultChain ??= fromNodeProviderChain()
  return defaultChain
}

/** One signer per Region, as long as the process lives; it resolves credentials per signature. */
const signers = new Map<string, SignatureV4>()

function signerFor(region: string): SignatureV4 {
  let signer = signers.get(region)
  if (!signer) {
    signer = new SignatureV4({
      service: 'transcribe',
      region,
      credentials: credentials(),
      sha256: Sha256,
    })
    signers.set(region, signer)
  }
  return signer
}

/** The Region and host sessions go to, or null when the Region is no Region name. */
function endpoint(): { region: string; hostname: string } | null {
  const region = resolveTranscribeRegion(env)
  const hostname = transcribeStreamingHost(region)
  return hostname ? { region, hostname } : null
}

/**
 * Presigns a Transcribe streaming WebSocket URL with SigV4 query signing, which makes no request:
 * the client opens it straight from the user's machine. The same code serves commercial and
 * GovCloud Regions, since only the Region names the host.
 */
async function createSession({ diarize, maxMs }: RealtimeSpeechRequest): Promise<SpeechSession> {
  const target = endpoint()
  if (!target)
    throw new SpeechTokenError('unconfigured', 'Speech-to-text service is not configured')
  const { region, hostname } = target
  const signed = await signerFor(region)
    .presign(
      {
        method: 'GET',
        protocol: 'wss:',
        hostname,
        port: TRANSCRIBE_STREAMING_PORT,
        path: PATH,
        headers: { host: `${hostname}:${TRANSCRIBE_STREAMING_PORT}` },
        query: {
          'language-code': env.AWS_TRANSCRIBE_LANGUAGE_CODE || DEFAULT_LANGUAGE_CODE,
          'media-encoding': 'pcm',
          'sample-rate': String(SAMPLE_RATE),
          'enable-partial-results-stabilization': 'true',
          ...(diarize ? { 'show-speaker-label': 'true' } : {}),
        },
      },
      { expiresIn: PRESIGN_EXPIRES_SECONDS }
    )
    .catch((error: unknown) => {
      logger.error('Could not sign an Amazon Transcribe session', {
        region,
        error: getErrorMessage(error),
      })
      throw new SpeechTokenError('provider_failed', 'Speech-to-text service could not be reached')
    })
  const query = Object.entries(signed.query ?? {})
    .flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : []))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&')
  return {
    protocol: 'aws-transcribe',
    url: `wss://${hostname}:${TRANSCRIBE_STREAMING_PORT}${PATH}?${query}`,
    sampleRate: SAMPLE_RATE,
    maxDurationMs: Math.min(maxMs, MAX_STREAM_MS),
  }
}

/**
 * Amazon Transcribe streaming, signed with the deployment's AWS credentials. Credentials cannot be
 * checked without a call, so it counts as configured when its Region is a Region name; a
 * deployment without credentials fails when the session is presigned.
 */
export const awsTranscribeSpeechAdapter: RealtimeSpeechAdapter = {
  protocol: 'aws-transcribe',
  isConfigured: () => endpoint() !== null,
  model: () => TRANSCRIBE_STREAMING_MODEL,
  createSession,
}
