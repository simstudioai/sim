# Polling Triggers

Read this before building a polling trigger (a service without reliable webhooks). Polling triggers do NOT use `buildTriggerSubBlocks`; they define subBlocks manually.

## Directory Structure

```
apps/sim/triggers/{service}/
├── index.ts              # Barrel export
└── poller.ts             # TriggerConfig with polling: true

apps/sim/lib/webhooks/polling/
└── {service}.ts           # PollingProviderHandler implementation
```

## Polling Handler (`apps/sim/lib/webhooks/polling/{service}.ts`)

```typescript
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import { getProviderConfig, type PollingProviderHandler, type PollOutcome, type PollWebhookContext } from '@/lib/webhooks/polling/types'
import { markWebhookSuccess, recordPollSourceFailure, resolveOAuthCredential, skipUncountedPollFailure, updateWebhookProviderConfig } from '@/lib/webhooks/polling/utils'
import { processPolledWebhookEvent } from '@/lib/webhooks/processor'

export const {service}PollingHandler: PollingProviderHandler = {
  provider: '{service}',
  label: '{Service}',

  async pollWebhook(ctx: PollWebhookContext): Promise<PollOutcome> {
    const { webhookData, workflowData, requestId, logger } = ctx
    const webhookId = webhookData.id
    const pollStartedAt = Date.now()

    try {
      // OAuth services only; RSS and IMAP omit this and read their own config. The OAuth provider ID can differ from the polling provider (Gmail polls as `gmail` but passes `google-email`)
      const accessToken = await resolveOAuthCredential(webhookData, '{oauthProviderId}', requestId)
      const config = getProviderConfig<{Service}WebhookConfig>(webhookData.providerConfig)

      // Initial state is provider-specific. A seeding source stores its cursor and emits nothing:
      if (!config.lastCheckedTimestamp) {
        await updateWebhookProviderConfig(webhookId, { lastCheckedTimestamp: new Date().toISOString() }, logger)
        await markWebhookSuccess(webhookId, logger)
        return 'success'
      }

      // Fetch changes since last poll, process with idempotency
      // ...

      await markWebhookSuccess(webhookId, logger)
      return 'success'
    } catch (error) {
      // Admission refusals and egress outages are skipped, never counted as failures
      const skipped = skipUncountedPollFailure(error, logger, webhookId)
      if (skipped) return skipped
      await recordPollSourceFailure(webhookData, pollStartedAt, error, 'Error processing {service} webhook:', logger)
      return 'failure'
    }
  },
}
```

**Key patterns:**
- Choose the first-poll behavior per source: Google Calendar, Drive, and Sheets seed state and emit nothing; RSS emits items newer than the webhook's `createdAt`, Gmail searches recent mail, and IMAP looks back a fixed window
- Use `pollingIdempotency.executeWithIdempotency(provider, key, callback)` for dedup
- Use `processPolledWebhookEvent(webhookData, workflowData, payload, requestId)` to fire the workflow
- Check its result before advancing any cursor or marking an item handled: when `!result.success`, call `throwIfAdmissionRefused(result)` (from `@/lib/webhooks/polling/utils`) and otherwise throw, as `gmail.ts` does. A capacity or billing refusal then retries on the next poll instead of the event being skipped for good
- Log through `ctx.logger` (already bound with `webhookId` and `pollId`, which equals `ctx.requestId`). Never add `{ requestId }` to a log line; the poll route's request context owns that field and overwrites it
- Use `updateWebhookProviderConfig(webhookId, partialConfig, logger)` for read-merge-write on state
- Advance state from a provider cursor (Drive `pageToken`, IMAP UIDs) or the latest server-side timestamp in responses (Calendar `updated`) when one exists, to avoid clock skew. Otherwise checkpoint the poll time and dedupe the overlap by item ID (RSS keeps `lastSeenGuids`)

## Trigger Config (`apps/sim/triggers/{service}/poller.ts`)

```typescript
import { {Service}Icon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { TriggerConfig } from '@/triggers/types'

export const {service}PollingTrigger: TriggerConfig = {
  id: '{service}_poller',
  name: '{Service} Trigger',
  provider: '{service}',
  description: 'Triggers when ...',
  version: '1.0.0',
  icon: {Service}Icon,
  polling: true,               // REQUIRED — routes to polling infrastructure

  subBlocks: [
    // OAuth services only; RSS and IMAP instead define the config fields their handler reads (feed URL, host, password)
    { id: 'triggerCredentials', type: 'oauth-input', title: 'Credentials', serviceId: '{service}', canonicalParamId: 'oauthCredential', requiredScopes: getScopesForService('{service}'), required: true, mode: 'trigger' },
    // ... service-specific config fields (dropdowns, inputs, switches) ...
    { id: 'triggerInstructions', type: 'text', title: 'Setup Instructions', hideFromPreview: true, mode: 'trigger', defaultValue: '...' },
  ],

  outputs: {
    // Must match the payload shape from processPolledWebhookEvent
  },
}
```

## Registration (4 places)

1. **`apps/sim/triggers/constants.ts`** — add provider to the `POLLING_PROVIDER_IDS` array (`POLLING_PROVIDERS` and the `PollingProvider` type derive from it)
2. **`apps/sim/lib/webhooks/polling/registry.ts`** — import handler, add to `POLLING_HANDLERS`
3. **`apps/sim/triggers/{service}/index.ts`** — barrel export: `export { {service}PollingTrigger } from './poller'`
4. **`apps/sim/triggers/registry.ts`** — import the trigger from `@/triggers/{service}`, add to `TRIGGER_REGISTRY`

## Helm Cron Job

Add to `helm/sim/values.yaml` under the existing polling cron jobs:

```yaml
{service}WebhookPoll:
  enabled: true
  name: {service}-webhook-poll
  description: "Polls {Service} for the {Service} trigger"
  schedule: "*/1 * * * *"
  path: "/api/webhooks/poll/{service}"
```

Mirror the existing `rssWebhookPoll` entry (`check:cron-parity` requires `name`, `description`, `schedule`, and `path`; concurrency and history limits default in `helm/sim/templates/cronjobs.yaml`), and add the matching line to `docker/crontab` under
`# Polling triggers` (copy the existing `rss` line's format). `bun run check:cron-parity` fails when
the two disagree.

## Reference Implementations

- Simple: `apps/sim/lib/webhooks/polling/rss.ts` + `apps/sim/triggers/rss/poller.ts`
- Complex (OAuth, attachments): `apps/sim/lib/webhooks/polling/gmail.ts` + `apps/sim/triggers/gmail/poller.ts`
- Cursor-based (changes API): `apps/sim/lib/webhooks/polling/google-drive.ts`
- Timestamp-based: `apps/sim/lib/webhooks/polling/google-calendar.ts`
