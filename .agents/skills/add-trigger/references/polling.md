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

```typescript illustrative
import { getErrorMessage } from '@sim/utils/errors'
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { getProviderConfig, type PollingProviderHandler, type PollOutcome, type PollWebhookContext } from '@/lib/webhooks/polling/types'
import { isUncountedPollFailure, markWebhookFailed, markWebhookSuccess, PollFetchError, readPollRetryAfterMs, recordPollSourceFailure, resolveOAuthCredential, skipUncountedPollFailure, throwIfAdmissionRefused, updateWebhookProviderConfig } from '@/lib/webhooks/polling/utils'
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

      const response = await outboundFetch(`https://api.{service}.com/changes?since=${config.lastCheckedTimestamp}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new PollFetchError(`{Service} API error: ${response.status}`, response.status, readPollRetryAfterMs(response.headers.get('retry-after'), body))
      }
      const { items, latestUpdated } = (await response.json()) as {Service}ChangesResponse

      let processedCount = 0
      let failedCount = 0
      for (const item of items) {
        try {
          await pollingIdempotency.executeWithIdempotency('{service}', `${webhookId}:${item.id}:${item.updated}`, async () => {
            const result = await processPolledWebhookEvent(webhookData, workflowData, { item }, requestId)
            if (!result.success) {
              throwIfAdmissionRefused(result)
              throw new Error(`Webhook processing failed (${result.statusCode}): ${result.error}`)
            }
            return { itemId: item.id, processed: true }
          })
          processedCount++
        } catch (error) {
          // An admission refusal or egress outage before anything completed skips the whole poll
          if (isUncountedPollFailure(error) && processedCount === 0) throw error
          logger.error('Failed to process polled item', { itemId: item.id, error: getErrorMessage(error, 'Unknown error') })
          failedCount++
        }
      }

      // Any failed item keeps the old cursor so the next poll retries it; idempotency skips the ones that landed
      const nextTimestamp = failedCount > 0 ? config.lastCheckedTimestamp : latestUpdated
      await updateWebhookProviderConfig(webhookId, { lastCheckedTimestamp: nextTimestamp }, logger)

      if (failedCount > 0 && processedCount === 0) {
        await markWebhookFailed(webhookId, logger)
        return 'failure'
      }
      await markWebhookSuccess(webhookId, logger)
      return 'success'
    } catch (error) {
      // Admission refusals and egress outages are skipped, never counted as failures
      const skipped = skipUncountedPollFailure(error, logger, webhookId)
      if (skipped) return skipped
      // Only source and credential failures reach here: this records a failure and backs off the next fetch
      await recordPollSourceFailure(webhookData, pollStartedAt, error, 'Error processing {service} webhook:', logger)
      return 'failure'
    }
  },
}
```

**Key patterns:**
- Choose the first-poll behavior per source: Google Calendar, Drive, and Sheets seed state and emit nothing; RSS emits items newer than the webhook's `createdAt`, Gmail searches recent mail, and IMAP looks back a fixed window
- Wrap each item in its own try/catch, as `google-calendar.ts`, `google-drive.ts`, and `hubspot.ts` do. An item failure counts in `failedCount`; it must never reach the outer catch, whose `recordPollSourceFailure` is for source and credential failures and backs off the next fetch. Rethrow only `isUncountedPollFailure(error)` while `processedCount === 0`. With any failed item, keep the old cursor; when every item failed, `markWebhookFailed` and return `'failure'`
- A poller whose cursor can stop mid-batch (IMAP UIDs, Gmail history) first rethrows on `holdsCursorPastCompletedItems(error)` even after items completed, and on another uncounted failure saves its cursor up to the refused item (see `imap.ts` and `gmail.ts`)
- Use `pollingIdempotency.executeWithIdempotency(provider, key, callback)` for dedup. The key starts with the webhook ID and, when an item can change, includes its version (`${webhookData.id}:${item.id}:${updated}`; Calendar uses `updated`, Drive the change `time`) so an edited item fires again. RSS items never change, so RSS keys on the GUID alone
- Use `processPolledWebhookEvent(webhookData, workflowData, payload, requestId)` to fire the workflow
- Check its result before advancing any cursor or marking an item handled: when `!result.success`, call `throwIfAdmissionRefused(result)` and otherwise throw. A capacity or billing refusal then retries on the next poll instead of the event being skipped for good
- Send every request through `outboundFetch` from `@/lib/core/network/outbound-fetch.server`, never the global `fetch`: `check:organization-egress` scans `apps/sim/lib/webhooks`. A user-supplied URL (RSS feed) instead goes through `validateUrlWithDNS` then `secureFetchWithPinnedIP` from `@/lib/core/security/input-validation.server` (see `rss.ts`)
- Throw `PollFetchError(message, status, readPollRetryAfterMs(retryAfterHeader, body))` on a non-2xx source response, so `recordPollSourceFailure` logs a 4xx at `warn` and honors `Retry-After`
- Log through `ctx.logger` (already bound with `webhookId` and `pollId`, which equals `ctx.requestId`). Never add `{ requestId }` to a log line; the poll route's request context owns that field and overwrites it
- Use `updateWebhookProviderConfig(webhookId, partialConfig, logger)` for read-merge-write on state
- Advance state from a provider cursor (Drive `pageToken`, IMAP UIDs) or the latest server-side timestamp in responses (Calendar `updated`) when one exists, to avoid clock skew. Otherwise checkpoint the poll time and dedupe the overlap by item ID (RSS keeps `lastSeenGuids`)

## Trigger Config (`apps/sim/triggers/{service}/poller.ts`)

```typescript illustrative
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

The `provider` is the polling provider ID. If the service also has path-delivered webhook triggers, give the poller its own provider ID (as Slack splits `slack` and `slack_app`): `apps/sim/triggers/constants.test.ts` fails when one provider owns both a polling trigger and path-delivered triggers, because polling membership makes the public trigger route reject the whole provider.

## Registration (4 places)

1. **`apps/sim/triggers/constants.ts`** — add provider to the `POLLING_PROVIDER_IDS` array (`POLLING_PROVIDERS` and the `PollingProvider` type derive from it)
2. **`apps/sim/lib/webhooks/polling/registry.ts`** — import handler, add to `POLLING_HANDLERS`
3. **`apps/sim/triggers/{service}/index.ts`** — barrel export: `export { {service}PollingTrigger } from './poller'`
4. **`apps/sim/triggers/registry.ts`** — import the trigger from `@/triggers/{service}`, add to `TRIGGER_REGISTRY`

Then wire it into the block like any trigger (see `apps/sim/blocks/blocks/rss.ts`): spread `...getTrigger('{service}_poller').subBlocks` into `subBlocks`, and set `triggers: { enabled: true, available: ['{service}_poller'] }`.

## Helm Cron Job

Add to `helm/sim/values.yaml` under `cronjobs.jobs`, next to the existing polling cron jobs. Keep the indentation exact: the job key at 4 spaces and its fields at 6, or `check:cron-parity` (which parses the file line by line) does not see the job:

```yaml illustrative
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

The job table in the self-hosting docs is generated from `cronjobs.jobs`: run `bun run generate:self-hosting-docs` and commit the result, or `bun run check:self-hosting-docs` fails.

## Reference Implementations

- Simple: `apps/sim/lib/webhooks/polling/rss.ts` + `apps/sim/triggers/rss/poller.ts`
- Complex (OAuth, attachments): `apps/sim/lib/webhooks/polling/gmail.ts` + `apps/sim/triggers/gmail/poller.ts`
- Cursor-based (changes API): `apps/sim/lib/webhooks/polling/google-drive.ts`
- Timestamp-based: `apps/sim/lib/webhooks/polling/google-calendar.ts`
