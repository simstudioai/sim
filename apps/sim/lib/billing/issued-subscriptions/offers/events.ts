/**
 * Sends an offer's claim email. The payload carries the claim token encrypted and the hash it
 * must still match, so a resend (new token) or a revoke before delivery makes the event a no-op.
 * Never change this value: queued events carry it.
 */
export const SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE = 'billing.subscription-offer-email'
