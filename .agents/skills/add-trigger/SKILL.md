---
name: add-trigger
description: Create webhook or polling triggers for a Sim integration
argument-hint: <service-name>
---

# Add Trigger

Research which events the service delivers by webhook; if it has no reliable webhooks, poll. Per-file trigger rules (payload shapes, `outputs` ↔ `formatInput`, the dropdown trigger) are in `apps/sim/triggers/AGENTS.md`.

Exemplars:

- Webhook with HMAC auth: `apps/sim/triggers/linear/` + `apps/sim/lib/webhooks/providers/linear.ts`
- Automatic subscription: `apps/sim/lib/webhooks/providers/calendly.ts`
- Polling: `apps/sim/lib/webhooks/polling/rss.ts` + `apps/sim/triggers/rss/poller.ts` (simple); `gmail.ts` (OAuth, attachments), `google-drive.ts` (changes cursor), `google-calendar.ts` (timestamps) in the same folder

## Webhook triggers

`triggers/{service}/utils.ts` holds the trigger options, setup instructions, extra fields, and output builder; each event is a file built with `buildTriggerSubBlocks`. Provider logic lives in one handler, `lib/webhooks/providers/{service}.ts`, registered in `PROVIDER_HANDLERS`. Without one, the default handler applies bearer-token auth. Implement only what the service needs:

- `verifyAuth` (`createHmacVerifier`, `verifyTokenAuth`), `matchEvent`, `extractIdempotencyId`, `formatInput` (return `{ input }`, or `skip` to drop the delivery), `handleChallenge`, `formatSuccessResponse`.
- `createSubscription` / `deleteSubscription` when the API can register webhooks. The orchestration layer calls them; touch no `route.ts`, `provider-subscriptions.ts`, or `deploy.ts`. Call the provider with `outboundFetch` (`@/lib/core/network/outbound-fetch.server`). Throw from `createSubscription` (orchestration rolls back the webhook row) and return `{ providerConfigUpdates: { externalId } }`; `deleteSubscription` logs and returns on failure, but throws when `ctx.strict` is set so cleanup can retry. Collect the API key as an extra field with `password: true`.

## Polling triggers

Polling triggers declare their subBlocks by hand (for OAuth services a credential `oauth-input` with `canonicalParamId: 'oauthCredential'`; RSS has none and IMAP takes manual fields; then config fields and instructions) and set `polling: true`. The handler in `lib/webhooks/polling/{service}.ts`:

- Seeds state on the first poll and emits nothing, so existing data doesn't flood the workflow.
- Dedupes with `pollingIdempotency.executeWithIdempotency` and fires with `processPolledWebhookEvent`.
- On a failed event, calls `throwIfAdmissionRefused(result)`. On an admission refusal it stops, leaves the remaining items unseen so they deliver later, and returns `'skipped'`.
- On a source failure (fetch, auth) calls `recordPollSourceFailure`, which backs off; `markWebhookFailed` only when every item failed, `markWebhookSuccess` otherwise.
- Saves state with `updateWebhookProviderConfig` (read-merge-write), and advances by the provider's cursor or server timestamps when it has them. Without them (RSS), checkpoint the poll time and dedupe the overlap by seen ids.

Register the handler in `POLLING_HANDLERS` and add a `{service}WebhookPoll` cron job to `helm/sim/values.yaml` beside `rssWebhookPoll`, with the matching `docker/crontab` line.

## Wiring into the block

Set `triggers: { enabled: true, available: [...] }` and spread each trigger's `getTrigger(id).subBlocks` after the tool subBlocks. On a versioned block, add the trigger to V1 when V2 spreads V1 (Google Calendar), otherwise to the visible V2 (Google Sheets). The docs list a trigger only if the visible block names it in `triggers.available`; check the generated page.

The shared selector context builder aliases only the legacy trigger credential ids (`credential`, `botCredential`, `customBotCredential`, `manualBotCredential`). Any other trigger credential subblock, such as `triggerCredentials`, needs `canonicalParamId: 'oauthCredential'` (or a manifest `sourceFields` alias) for dependent selectors to resolve.
