import { chosenSpeechProvider } from '@sim/deployment-config/speech-provider'
import { createLogger } from '@sim/logger'
import type { SpeechProtocol } from '@sim/speech-protocol'
import { env } from '@/lib/core/config/env'
import { SpeechTokenError } from '@/lib/speech/realtime/errors'
import { getRealtimeSpeechAdapter, isRealtimeSpeechProvider } from '@/lib/speech/realtime/providers'
import type { RealtimeSpeechAdapter, RealtimeSpeechPurpose } from '@/lib/speech/realtime/types'

const logger = createLogger('RealtimeSpeech')

/** Clients from before there was a choice speak ElevenLabs only, and say nothing about it. */
const LEGACY_PROTOCOLS: readonly SpeechProtocol[] = ['elevenlabs-realtime']

/** The unknown `SPEECH_TO_TEXT_PROVIDER` already warned of, so it is said once, not per request. */
let warnedOf: string | null = null

/**
 * The provider the deployment is set up with, or null when none is usable. Only ElevenLabs is
 * ever chosen unasked: OpenAI and Amazon Transcribe need `SPEECH_TO_TEXT_PROVIDER` to name them,
 * so an upgrade never starts sending speech somewhere it did not go before.
 */
function configuredAdapter(): RealtimeSpeechAdapter | null {
  const chosen = chosenSpeechProvider(env.SPEECH_TO_TEXT_PROVIDER) ?? 'elevenlabs'
  if (!isRealtimeSpeechProvider(chosen)) {
    if (warnedOf !== chosen) {
      warnedOf = chosen
      logger.warn('SPEECH_TO_TEXT_PROVIDER names no provider; speech-to-text is off', { chosen })
    }
    return null
  }
  const adapter = getRealtimeSpeechAdapter(chosen)
  return adapter.isConfigured() ? adapter : null
}

/**
 * The model a session for `purpose` runs on now, for a client that speaks every protocol, or
 * ElevenLabs' when nothing is configured: what a record names before its first session corrects it.
 */
export function currentRealtimeSpeechModel(
  purpose: RealtimeSpeechPurpose,
  keyterms?: readonly string[]
): string {
  return (configuredAdapter() ?? getRealtimeSpeechAdapter('elevenlabs')).model(purpose, keyterms)
}

/** Whether this deployment's speech goes to ElevenLabs, whose batch API can transcribe a meeting again. */
export function isElevenLabsSpeech(): boolean {
  return configuredAdapter()?.protocol === 'elevenlabs-realtime'
}

/** Whether this deployment can transcribe speech at all, for a client that speaks every protocol. */
export function hasSTTService(): boolean {
  return configuredAdapter() !== null
}

/**
 * The provider to open a session with, for a client that speaks `protocols`: the deployment's
 * own, or none. A client that does not speak it is refused, never sent to another provider, so
 * speech goes only where the operator chose; one that names no protocols speaks ElevenLabs'.
 */
export function selectRealtimeSpeechAdapter(
  protocols: readonly string[] | undefined
): RealtimeSpeechAdapter {
  const spoken = protocols && protocols.length > 0 ? protocols : LEGACY_PROTOCOLS
  const adapter = configuredAdapter()
  if (!adapter) {
    // An unknown name was already warned of, once, by `configuredAdapter`.
    const chosen = chosenSpeechProvider(env.SPEECH_TO_TEXT_PROVIDER)
    if (chosen && isRealtimeSpeechProvider(chosen)) {
      logger.warn('The chosen speech-to-text provider is not configured', { chosen })
    }
    throw new SpeechTokenError('unconfigured', 'Speech-to-text service is not configured')
  }
  if (spoken.includes(adapter.protocol)) return adapter
  throw new SpeechTokenError(
    'unconfigured',
    'This version of the app cannot use the speech-to-text service. Update the app to continue.'
  )
}
