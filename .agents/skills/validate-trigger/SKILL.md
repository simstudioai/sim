---
name: validate-trigger
description: Validate an existing Sim webhook trigger against provider API docs and repository conventions
argument-hint: <service-name> [api-docs-url]
---

# Validate Trigger

The rules are in `/add-trigger` and `apps/sim/triggers/AGENTS.md`; this skill is the audit procedure. Read every file in `apps/sim/triggers/{service}/`, the handler `apps/sim/lib/webhooks/providers/<handler-basename>.ts` (kebab-case: `azure-devops.ts` for `azure_devops`) and its registry entry, and the block's trigger wiring. If a trigger subblock uses a `selectorKey`, also run the `validate-selector` skill.

The service's webhook docs are the source of truth for event types and payloads, the signature method (algorithm, header, secret format), any challenge handshake, the subscription API, and retry behaviour. Report payload fields the docs don't show instead of guessing them.

## Checks

- **Definitions.** Webhook triggers use `buildTriggerSubBlocks` (directly or through a service wrapper) unless they deliberately keep a custom layout, as `apps/sim/triggers/airtable/webhook.ts` does. Trigger ids follow `{service}_{event}`, and `provider` equals the handler registry key.
- **Event mapping.** Every trigger id `matchEvent` references exists in the service's trigger options and maps to the documented event type; a generic webhook trigger passes every event. Challenge or verification events never match. Trigger utils are loaded with a dynamic `await import()` to avoid a cycle.
- **Auth.** `verifyAuth` uses the documented algorithm, header name, and signature format (hex, `sha256=` prefix, base64), computed over the raw body, compared with `safeCompare` (never `===`), and fails closed when a required secret is missing. It runs before any processing; the replay window tolerates provider retries without being loose; secrets are never logged, even at debug.
- **`formatInput`.** Matches `outputs` exactly per `apps/sim/triggers/AGENTS.md`, nested at the right depth, returned as `{ input }`.
- **Idempotency.** `extractIdempotencyId` uses the provider's delivery id (`Linear-Delivery`, `svix-id`) when there is one, otherwise a content id like `${type}:${id}`, never a timestamp (that breaks dedup on retries).
- **Challenge.** `handleChallenge` returns exactly the documented response; env-backed secrets resolve through `resolveEnvVarsInObject`.
- **Subscriptions.** `createSubscription` calls the right endpoint with the right events and `getNotificationUrl(ctx.webhook)`, maps 401 and similar to friendly messages, and returns the external id. `deleteSubscription` treats 404 as done and skips quietly when the key or external id is missing, unless `ctx.strict` is set, when it throws. No provider logic in the shared orchestration (`route.ts`, `provider-subscriptions.ts`, `deploy.ts`).
- **Registration.** Every trigger file has an `apps/sim/triggers/registry.ts` entry keyed by its exact id.
- **Block wiring.** `triggers.available` and the spread `getTrigger(...).subBlocks` name the same triggers.

## Report and fix

Report as **Critical** (wrong signature algorithm or header, `===` on secrets, missing `verifyAuth` for signed webhooks, `formatInput`/`outputs` mismatch, id mismatches across trigger, registry, and block, provider logic in shared orchestration, a wrong subscription endpoint, or a selector security break), **Warning** (missing idempotency or challenge handling, timestamps in idempotency keys, too tight a replay window, unfiltered challenge events, undiscoverable fields, incomplete setup instructions), and **Suggestion** (descriptions, extra outputs, messages, logging). Fix every critical and warning, and suggestions where cheap.

Run the handler's tests with `bun run --cwd apps/sim test lib/webhooks/providers/<handler-basename>`: handler files are kebab-case (`azure-devops.ts`) while trigger folders are snake_case (`azure_devops`).
