import { RESPONSE_STOPPED } from '@/components/chat/turn-notice'

/**
 * Combined size of one message's attachments. They are sent as base64, which adds a third, inside
 * a request body the server caps at 10 MB (`PROXY_CLIENT_MAX_BODY_BYTES`). Encoded, 7 MB leaves
 * about 680 KB for the message text.
 */
export const CHAT_MAX_ATTACHMENT_BYTES = 7 * 1024 * 1024

export const CHAT_ERROR_MESSAGES = {
  GENERIC_ERROR: "Couldn't process your message. Try again.",
  CHAT_UNAVAILABLE: 'Try again later.',
  CONNECTION_FAILED: "Couldn't connect. Check your connection and try again.",
  INCOMPLETE_REPLY: 'This reply was cut off. Try again.',
} as const

/** The one notice that is not a failure: the visitor stopped the reply themselves. */
export const CHAT_STOPPED_NOTICE = { kind: 'stopped', text: RESPONSE_STOPPED } as const

/** The notice on a reply that broke off partway. */
export const CHAT_INCOMPLETE_NOTICE = {
  kind: 'error',
  text: CHAT_ERROR_MESSAGES.INCOMPLETE_REPLY,
} as const

/**
 * What a visitor is told when the server refuses a message. Keyed by status because the server's
 * own reasons are written for the chat's owner and can mention their billing.
 */
export const CHAT_REFUSAL_MESSAGES: Partial<Record<number, string>> = {
  401: 'Your session expired. Refresh the page to sign in again.',
  402: "This chat can't reply right now. Try again later.",
  403: "This chat isn't available right now.",
  404: 'This chat is unavailable.',
  413: 'Your message is too large. Send fewer or smaller files.',
  429: 'This chat is busy. Wait a moment and try again.',
}

export const CHAT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000
