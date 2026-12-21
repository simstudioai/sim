/** ElevenLabs' batch model, which transcribes a whole recording at once. */
export const ELEVENLABS_BATCH_MODEL = 'scribe_v3'
/** {@link ELEVENLABS_BATCH_MODEL} given key terms, which cost more. */
const ELEVENLABS_BATCH_WITH_KEYTERMS = 'scribe_v3+keyterms'

/** Each batch model's published price for an hour of audio, in dollars. */
const COST_PER_HOUR: Record<string, number> = {
  [ELEVENLABS_BATCH_MODEL]: 0.2,
  /** Key terms add $0.05 an hour on batch. */
  [ELEVENLABS_BATCH_WITH_KEYTERMS]: 0.25,
}

/** The model a batch request is billed as, given the key terms it sends. */
export function batchSpeechModel(keyterms: readonly string[]): string {
  return keyterms.length > 0 ? ELEVENLABS_BATCH_WITH_KEYTERMS : ELEVENLABS_BATCH_MODEL
}

/** What an hour of a batch model costs; one the catalog does not know is priced with key terms. */
export function batchSpeechCostPerHour(model: string): number {
  return Object.hasOwn(COST_PER_HOUR, model)
    ? COST_PER_HOUR[model]
    : COST_PER_HOUR[ELEVENLABS_BATCH_WITH_KEYTERMS]
}
