/**
 * Outbox event that makes a sponsorship's Stripe subscription match its desired lifecycle on the
 * row: the end date and, when continuing, the paid phase after it. Kept apart from the handler so
 * the outbox registry can name it without loading the handler's imports.
 */
export const SPONSORSHIP_SYNC_EVENT_TYPE = 'stripe.sync-sponsorship'
