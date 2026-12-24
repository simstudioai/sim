import type { SpeechProtocol, SpeechSession } from '@sim/speech-protocol'

export type RealtimeSpeechProvider = 'elevenlabs' | 'openai' | 'aws-transcribe'

/** A meeting track, transcribed for up to an hour, or a short dictation into a text field. */
export type RealtimeSpeechPurpose = 'meeting' | 'dictation'

/** What a caller asks of a session. */
export interface RealtimeSpeechRequest {
  purpose: RealtimeSpeechPurpose
  /** Tell speakers apart, where the provider can. */
  diarize: boolean
  /** The longest the session may run; the provider may allow less. */
  maxMs: number
  /** Who the session is for, which a provider may ask to know as a hash. */
  userId: string
  /** Words to get right, such as the names of the people speaking, where the provider can. */
  keyterms?: readonly string[]
}

/** One speech-to-text provider on the server: whether it is set up, its model, and how it opens a session. */
export interface RealtimeSpeechAdapter {
  protocol: SpeechProtocol
  /** Whether the deployment has what this provider needs; never calls out. */
  isConfigured(): boolean
  /**
   * What a session for this purpose is billed as: its model, and the key terms it is given where
   * the provider charges for them.
   */
  model(purpose: RealtimeSpeechPurpose, keyterms?: readonly string[]): string
  createSession(request: RealtimeSpeechRequest): Promise<SpeechSession>
}
