import { isElevenLabsSpeech } from '@/lib/speech/realtime'
import { uploadStorageProvider } from '@/lib/uploads/upload-session/provider'

/**
 * Whether this deployment can transcribe a meeting again from its audio: its speech goes to
 * ElevenLabs, and its storage is one ElevenLabs can read a signed URL from. Local storage is not.
 */
export function isBatchRefinementAvailable(): boolean {
  return isElevenLabsSpeech() && uploadStorageProvider() !== 'local'
}
