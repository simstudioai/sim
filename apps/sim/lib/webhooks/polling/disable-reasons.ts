/**
 * Every reason Sim turns a polling trigger off on its own, stored in
 * `webhook.disabled_reason` when it does.
 */
const WEBHOOK_DISABLE_REASONS = ['consecutive_failures', 'credential_revoked'] as const

export type WebhookDisableReason = (typeof WEBHOOK_DISABLE_REASONS)[number]

/**
 * User-facing sentence for each reason. Fixed copy rather than the underlying
 * error, which can carry a provider's response or customer data.
 */
export const WEBHOOK_DISABLE_REASON_COPY: Record<WebhookDisableReason, string> = {
  consecutive_failures: 'It failed too many times in a row.',
  credential_revoked:
    'Access to the connected account was revoked. Reconnect the account to turn the trigger back on.',
}

/** Full sentence shown wherever a trigger Sim turned off is displayed. */
export function describeWebhookDisable(reason: WebhookDisableReason): string {
  return `Turned off by Sim. ${WEBHOOK_DISABLE_REASON_COPY[reason]}`
}

/**
 * Reads a stored reason back from a webhook row. Null unless the row is off
 * and the value is a known reason, so a stale value on a row turned back on
 * elsewhere, or a value this build does not know, never surfaces.
 */
export function readWebhookDisableReason(
  isActive: boolean | undefined,
  value: unknown
): WebhookDisableReason | null {
  if (isActive !== false || typeof value !== 'string') return null
  return WEBHOOK_DISABLE_REASONS.find((reason) => reason === value) ?? null
}
