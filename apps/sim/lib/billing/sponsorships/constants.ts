/**
 * Sponsorship names other modules refer to without loading the sponsorship handlers: the outbox
 * registry names the events.
 */

/** Outbox event that creates a sponsored Pro for Teams or Max for Teams subscription and activates it. */
export const SPONSORED_TEAM_ISSUE_EVENT_TYPE = 'stripe.issue-sponsored-team'

/**
 * Outbox event that makes a sponsorship's Stripe subscription match its desired lifecycle on the
 * row: the end date and, when continuing, the paid phase after it.
 */
export const SPONSORSHIP_SYNC_EVENT_TYPE = 'stripe.sync-sponsorship'

/** Outbox event that cancels the Stripe subscription of a sponsorship an admin ended now. */
export const SPONSORSHIP_END_EVENT_TYPE = 'stripe.end-sponsorship'
