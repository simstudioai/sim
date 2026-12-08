/**
 * Outbox event that creates a sponsored Pro for Teams or Max for Teams subscription in Stripe and
 * activates it. Kept apart from the handler so the outbox registry can name it without loading the
 * handler's imports.
 */
export const SPONSORED_TEAM_ISSUE_EVENT_TYPE = 'stripe.issue-sponsored-team'
