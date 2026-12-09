/**
 * Sponsorship names other modules refer to without loading the sponsorship handlers: the outbox
 * registry names the events, and the Enterprise reconciler carries the lifecycle key across.
 */

/** Outbox event that creates a sponsored Pro for Teams or Max for Teams subscription and activates it. */
export const SPONSORED_TEAM_ISSUE_EVENT_TYPE = 'stripe.issue-sponsored-team'

/**
 * Outbox event that makes a sponsorship's Stripe subscription match its desired lifecycle on the
 * row: the end date and, when continuing, the paid phase after it.
 */
export const SPONSORSHIP_SYNC_EVENT_TYPE = 'stripe.sync-sponsorship'

/**
 * The local subscription metadata key holding a sponsorship's desired lifecycle. Enterprise rows
 * copy their metadata from Stripe on every webhook, so the Enterprise reconciler carries this key
 * across.
 */
export const SPONSORSHIP_LIFECYCLE_METADATA_KEY = 'sponsorshipLifecycle'
