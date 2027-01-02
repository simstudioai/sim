import { IdempotencyService } from '@/lib/core/idempotency/service'

/**
 * Idempotency service for Stripe webhook handlers.
 *
 * Stripe delivers webhook events at-least-once and retries failed
 * deliveries for up to 3 days. Handlers that perform non-idempotent work
 * (crediting accounts, removing credits, resetting usage trackers, etc.)
 * must be wrapped in a claim so duplicate deliveries are collapsed to a
 * single execution.
 *
 * Storage is **forced to Postgres** regardless of whether Redis is
 * configured, so a claim is as durable as the billing rows it guards. The
 * latency cost (1–5 ms per claim/store) is invisible on webhook responses,
 * and volume is low enough (roughly one event per customer per billing
 * cycle) that DB storage scales comfortably.
 *
 * The claim is not the guarantee for money-moving work: it is taken before
 * the operation runs, and its completed result is written in a separate
 * write after the operation commits. A throw in between releases the claim
 * and a crash lets it expire, so Stripe's retry runs the operation again. Work
 * that must happen once records its own marker, keyed by the Stripe object,
 * in the same transaction as its effect (as `addPrepaidCredit` does with
 * `credit_purchase_grant`).
 *
 * `retryFailures: true` means a thrown handler releases the claim so
 * Stripe's next retry runs from scratch — without it, one transient
 * failure would poison the key for the whole TTL window.
 *
 * Completed results live for 7 days, slightly longer than Stripe's 3-day
 * retry horizon. An `in-progress` claim has a separate 10-minute lease, so a
 * worker crash cannot block every Stripe retry for the full result TTL.
 * `atomicallyClaimDb` reclaims stale claims inline (correctness does not
 * depend on cleanup running), and the external cleanup cron hits
 * `/api/webhooks/cleanup/idempotency` to bound table size.
 */
export const stripeWebhookIdempotency = new IdempotencyService({
  namespace: 'stripe-webhook',
  ttlSeconds: 60 * 60 * 24 * 7,
  inProgressTtlSeconds: 60 * 10,
  retryFailures: true,
  forceStorage: 'database',
})
