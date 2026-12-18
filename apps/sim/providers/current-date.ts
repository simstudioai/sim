const CURRENT_DATE_LINE = /^Current date: \d{4}-\d{2}-\d{2}\.$/

/** The line an Agent adds to its system message, so the model knows today's date. */
export function currentDateLine(): string {
  return `Current date: ${new Date().toISOString().slice(0, 10)}.`
}

/** Whether a system prompt is only {@link currentDateLine}, so its author wrote nothing to send. */
export function isCurrentDateLine(systemPrompt: string): boolean {
  return CURRENT_DATE_LINE.test(systemPrompt)
}
