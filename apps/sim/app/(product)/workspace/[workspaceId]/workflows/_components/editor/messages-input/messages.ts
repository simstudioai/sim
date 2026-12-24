/** One message of an Agent block's history, as the block stores and the provider reads it. */
export interface Message {
  role: MessageRole
  content: string
}

/** Who a message speaks as. */
export type MessageRole = 'system' | 'user' | 'assistant'

const isMessage = (value: unknown): value is Message =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { role?: unknown }).role === 'string' &&
  typeof (value as { content?: unknown }).content === 'string'

/** The stored value as messages, or `null` when it is not a list of well-formed messages. */
export function toMessages(value: unknown): Message[] | null {
  return Array.isArray(value) && value.every(isMessage) ? value : null
}
