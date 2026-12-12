import { getToolParams } from '@/tools/metadata'

/**
 * The params of a built-in tool that only a person may set: a destructive operation's explicit
 * confirmation, declared with `requiresHumanConfirmation`. Read from the generated metadata, so
 * callers stay off the executable tool registry.
 */
export function humanConfirmationParams(toolId: string): string[] {
  return Object.entries(getToolParams(toolId) ?? {})
    .filter(([, param]) => param?.requiresHumanConfirmation === true)
    .map(([paramId]) => paramId)
}

/**
 * Whether a confirmation value leaves its operation unconfirmed. Anything else, including a
 * reference resolved at run time, counts as confirming.
 */
export function isDeclinedConfirmation(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === false ||
    value === '' ||
    value === 'false' ||
    value === 'no'
  )
}

/** Why an AI may not supply a confirmation, and what the person has to do instead. */
export function humanConfirmationMessage(subject: string, fields: readonly string[]): string {
  const named = fields.map((field) => `"${field}"`).join(', ')
  return `${subject} needs a person's explicit confirmation (${named}), which Copilot cannot give. Ask the user to set it themselves in the workflow editor.`
}
