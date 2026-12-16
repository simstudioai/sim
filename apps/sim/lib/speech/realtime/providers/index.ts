import { awsTranscribeSpeechAdapter } from '@/lib/speech/realtime/providers/aws-transcribe'
import { elevenLabsSpeechAdapter } from '@/lib/speech/realtime/providers/elevenlabs'
import { openAISpeechAdapter } from '@/lib/speech/realtime/providers/openai'
import type { RealtimeSpeechAdapter, RealtimeSpeechProvider } from '@/lib/speech/realtime/types'

const ADAPTERS: Record<RealtimeSpeechProvider, RealtimeSpeechAdapter> = {
  elevenlabs: elevenLabsSpeechAdapter,
  openai: openAISpeechAdapter,
  'aws-transcribe': awsTranscribeSpeechAdapter,
}

export function getRealtimeSpeechAdapter(provider: RealtimeSpeechProvider): RealtimeSpeechAdapter {
  return ADAPTERS[provider]
}

export function isRealtimeSpeechProvider(value: string): value is RealtimeSpeechProvider {
  return Object.hasOwn(ADAPTERS, value)
}
