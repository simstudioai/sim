/**
 * The speech-to-text provider `SPEECH_TO_TEXT_PROVIDER` names, trimmed, or undefined when it names
 * none. Pure, so Sim's CSP builder reads it the same way the provider registry does.
 */
export function chosenSpeechProvider(value: string | undefined): string | undefined {
  return value?.trim() || undefined
}
