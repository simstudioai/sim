import { connectTranscribe } from './aws-transcribe'
import { connectElevenLabs } from './elevenlabs'
import { connectOpenAI } from './openai'
import type { SpeechConnection, SpeechProtocol, SpeechSession, SpeechSessionEvents } from './types'

const CONNECTORS: Record<
  SpeechProtocol,
  (session: SpeechSession, events: SpeechSessionEvents) => SpeechConnection
> = {
  'elevenlabs-realtime': connectElevenLabs,
  'openai-realtime': connectOpenAI,
  'aws-transcribe': connectTranscribe,
}

/**
 * Opens a session Sim gave out, in whatever protocol its provider speaks. Callers always send
 * 16 kHz PCM16; the connection converts it to the session's rate. It does not check where the
 * session goes: run `parseSpeechSession` on one from anywhere but Sim.
 */
export function connectSpeech(
  session: SpeechSession,
  events: SpeechSessionEvents
): SpeechConnection {
  return CONNECTORS[session.protocol](session, events)
}
