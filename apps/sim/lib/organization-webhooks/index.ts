/**
 * Organization webhooks, server-only: recording events and pruning their history.
 *
 * Not re-exported here, on purpose:
 * - `events.ts` stays dependency-free and is imported directly by the API contracts, which
 *   client code reaches, and by the outbox registry, which must not load any handler module.
 * - `outbox.ts` is imported lazily by the outbox registry, by its own path, so a worker run loads
 *   it only when a webhook event is due.
 * - The application use cases and operations have their own barrel, `./application`.
 */
export { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks/emit'
export { pruneOrganizationWebhookHistory } from '@/lib/organization-webhooks/retention'
