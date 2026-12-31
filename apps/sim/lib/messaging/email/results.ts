import type { SendEmailResult } from '@/lib/messaging/email/types'

/** Every result `sendEmail` reports as a success though nothing was handed to a provider. */
const UNDELIVERED_IDS = new Set<string>()

function undeliveredResult(id: string, message: string): SendEmailResult {
  UNDELIVERED_IDS.add(id)
  return { success: true, message, data: { id } }
}

/** `sendEmail` skipped a recipient who unsubscribed from the email's type. */
export const SKIPPED_UNSUBSCRIBED_RESULT = undeliveredResult(
  'skipped-unsubscribed',
  'Email skipped (user unsubscribed)'
)

/** No email service is configured, so `sendEmail` only logged the email. */
export const MOCK_EMAIL_RESULT = undeliveredResult(
  'mock-email-id',
  'Email logging successful (no email service configured)'
)

/** `sendEmail` skipped a recipient on the access-control ban list. */
export const SKIPPED_BANNED_RESULT = undeliveredResult(
  'skipped-banned',
  'Email skipped (recipient on access-control ban list)'
)

/**
 * Whether a `sendEmail` result means the email was handed to a provider. A skipped or logged-only
 * send also reports `success`, so a caller that promises notice must check this instead.
 */
export function wasEmailDelivered(result: SendEmailResult): boolean {
  const id =
    typeof result.data === 'object' && result.data !== null && 'id' in result.data
      ? result.data.id
      : undefined
  return result.success && !(typeof id === 'string' && UNDELIVERED_IDS.has(id))
}
