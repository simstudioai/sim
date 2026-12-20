export const ELEVENLABS_MEETING_MODEL = 'scribe_v3_live'
/** A meeting session of {@link ELEVENLABS_MEETING_MODEL}, which is always given key terms. */
export const ELEVENLABS_MEETING_WITH_KEYTERMS = 'scribe_v3_live+keyterms'
export const ELEVENLABS_DICTATION_MODEL = 'scribe_v2_realtime'
/** Transcribe has no model to choose; this names it in meeting records and billing. */
export const TRANSCRIBE_STREAMING_MODEL = 'amazon-transcribe-streaming'

/** Each realtime model's published price for an hour of one stream, in dollars. */
const COST_PER_HOUR: Record<string, number> = {
  [ELEVENLABS_MEETING_MODEL]: 0.22,
  /** Key terms add $0.05 an hour for as long as a session has any. */
  [ELEVENLABS_MEETING_WITH_KEYTERMS]: 0.27,
  [ELEVENLABS_DICTATION_MODEL]: 0.22,
  'gpt-4o-mini-transcribe': 0.18,
  'gpt-4o-mini-transcribe-2025-12-15': 0.18,
  'gpt-4o-transcribe': 0.36,
  /** US East's first pricing tier; other Regions, GovCloud included, cost somewhat more. */
  [TRANSCRIBE_STREAMING_MODEL]: 1.44,
}

/**
 * What an hour of a model costs. A model the catalog does not know, as meetings recorded before
 * it was kept, is priced as ElevenLabs, which transcribed every meeting until then.
 */
export function realtimeSpeechCostPerHour(model: string | null | undefined): number {
  return model && Object.hasOwn(COST_PER_HOUR, model)
    ? COST_PER_HOUR[model]
    : COST_PER_HOUR[ELEVENLABS_MEETING_MODEL]
}

/**
 * What dictation is billed over its provider's price. Dictation cost $0.008 a minute when
 * ElevenLabs, at $0.22 an hour, was its only provider; this keeps that price exactly.
 */
const DICTATION_MARKUP = (0.008 * 60) / 0.22

/** What a dictation session of `minutes` on `model` is billed, before the cost multiplier. */
export function dictationSessionCost(minutes: number, model: string): number {
  return (minutes / 60) * realtimeSpeechCostPerHour(model) * DICTATION_MARKUP
}
