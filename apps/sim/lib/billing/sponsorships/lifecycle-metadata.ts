/**
 * The local subscription metadata key holding a sponsorship's desired lifecycle. Enterprise rows
 * copy their metadata from Stripe on every webhook, so the Enterprise reconciler carries this key
 * across. Kept apart from the lifecycle so the reconciler does not load it.
 */
export const SPONSORSHIP_LIFECYCLE_METADATA_KEY = 'sponsorshipLifecycle'
