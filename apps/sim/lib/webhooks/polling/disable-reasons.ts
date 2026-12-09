/** Every reason Sim turns a polling trigger off on its own. */
export type WebhookDisableReason = 'consecutive_failures' | 'credential_revoked'

/**
 * User-facing sentence for each reason. Fixed copy rather than the underlying
 * error, which can carry a provider's response or customer data.
 */
export const WEBHOOK_DISABLE_REASON_COPY: Record<WebhookDisableReason, string> = {
  consecutive_failures: 'It failed too many times in a row.',
  credential_revoked:
    'Access to the connected account was revoked. Reconnect the account, then turn the trigger back on.',
}
