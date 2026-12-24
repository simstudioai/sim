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
import { getErrorMessage } from '@sim/utils/errors'
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { getProviderConfig, type PollingProviderHandler, type PollOutcome, type PollWebhookContext } from '@/lib/webhooks/polling/types'
import { isUncountedPollFailure, markWebhookFailed, markWebhookSuccess, PollFetchError, readPollRetryAfterMs, recordPollSourceFailure, resolveOAuthCredential, skipUncountedPollFailure, throwIfAdmissionRefused, updateWebhookProviderConfig } from '@/lib/webhooks/polling/utils'
import { processPolledWebhookEvent } from '@/lib/webhooks/processor'

const MAX_ITEMS_PER_POLL = 50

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

      // Sorted by (updated, id), strictly after the saved (updated, id) pair, and a page no larger than the cap.
      // A timestamp alone stalls once a full page shares one `updated`. With no saved id (just seeded), ask for `updated > since` only
      const response = await outboundFetch(`https://api.{service}.com/changes?after=${config.lastCheckedTimestamp}&afterId=${config.lastCheckedId ?? ''}&sort=updated_asc,id_asc&limit=${MAX_ITEMS_PER_POLL}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new PollFetchError(`{Service} API error: ${response.status}`, response.status, readPollRetryAfterMs(response.headers.get('retry-after'), body))
      }
      const { items } = (await response.json()) as {Service}ChangesResponse

      let processedCount = 0
      let failedCount = 0
      // The cursor stops at the last item delivered before the first failure; later items re-fetch next poll
      let cursor = { lastCheckedTimestamp: config.lastCheckedTimestamp, lastCheckedId: config.lastCheckedId }
      for (const item of items.slice(0, MAX_ITEMS_PER_POLL)) {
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
          if (failedCount === 0) cursor = { lastCheckedTimestamp: item.updated, lastCheckedId: item.id }
        } catch (error) {
          // An admission refusal or egress outage before anything completed skips the whole poll
          if (isUncountedPollFailure(error) && processedCount === 0) throw error
          logger.error('Failed to process polled item', { itemId: item.id, error: getErrorMessage(error, 'Unknown error') })
          failedCount++
        }
      }

      // Idempotency skips re-fetched items past the cursor that already ran
      await updateWebhookProviderConfig(webhookId, cursor, logger)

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
- Cap the runs one poll can start and ask the API for a page no larger than the cap. Clamp any configured limit to a hard maximum: `hubspot.ts` clamps `maxRecordsPerPoll` to `MAX_MAX_RECORDS`, while `MAX_EVENTS_PER_POLL` (`google-calendar.ts`), `MAX_ROWS_PER_POLL` (`google-sheets.ts`), and `MAX_FILES_PER_POLL` (`google-drive.ts`) are only defaults that a `max*PerPoll` config value overrides unclamped. Items past the cap roll over, so the cursor may only move to the last item delivered, which needs results sorted oldest first: request ascending order, or sort locally before slicing (`hubspot.ts` sorts by `(timestamp, id)`). Save the cursor as a `(timestamp, id)` pair and fetch strictly after it, as HubSpot's two filter groups do (`updated > ts`, or `updated = ts` and `id > lastId`), or use a provider page cursor. A timestamp alone stalls: once a full page shares one timestamp, an inclusive filter returns that page forever and an exclusive one skips the rest of the tie. When the API cannot filter on an ID, save the timestamp with the IDs already handled from it on, and read past those until the cap of new items is reached (`outlook.ts`). A newest-first list cannot roll over: a poller that stops at its cap and moves the cursor to now loses the oldest items of a larger burst. Use an ascending sort whenever the API offers one
- On an item failure, stop the cursor at the last item delivered before the first failure (`cursorFrozen` in `hubspot.ts`), not at the old cursor, so items delivered before the failure are not fetched again. A persistently failing item still holds the cursor: the items after it re-fetch every poll and idempotency skips the ones that already ran
- Wrap each item in its own try/catch, as `google-calendar.ts`, `google-drive.ts`, and `hubspot.ts` do. An item failure counts in `failedCount`; it must never reach the outer catch, whose `recordPollSourceFailure` is for source and credential failures and backs off the next fetch. Rethrow only `isUncountedPollFailure(error)` while `processedCount === 0`. When every item failed, `markWebhookFailed` and return `'failure'`
- A poller whose cursor can stop mid-batch (IMAP UIDs, Gmail history, Outlook received times) first rethrows on `holdsCursorPastCompletedItems(error)` even after items completed, and on another uncounted failure saves its cursor up to the refused item (see `imap.ts`, `outlook.ts`, and `gmail.ts`)
- Use `pollingIdempotency.executeWithIdempotency(provider, key, callback)` for dedup. The key starts with the webhook ID and, when an item can change, includes its version (`${webhookData.id}:${item.id}:${updated}`; Calendar uses `updated`, Drive the change `time`) so an edited item fires again. RSS items never change, so RSS keys on the GUID alone
- Nothing renews a claim. One left by a process that died mid-handover lasts an hour, so keep a handover well under that (`POLL_ATTACHMENT_TIMEOUT_MS` bounds an email's attachments). `executeWithIdempotency` holds the whole poll until then and counts the item as failed; `executeOrSkipInProgress` lets the poll go on, as long as the cursor stays at the in-progress item (`outlook.ts`)
- Use `processPolledWebhookEvent(webhookData, workflowData, payload, requestId)` to fire the workflow
- Check its result before advancing any cursor or marking an item handled: when `!result.success`, call `throwIfAdmissionRefused(result)` and otherwise throw. A capacity or billing refusal then retries on the next poll instead of the event being skipped for good
- Send every request through `outboundFetch` from `@/lib/core/network/outbound-fetch.server`, never the global `fetch`: `check:organization-egress` scans `apps/sim/lib/webhooks`. A user-supplied URL (RSS feed) instead goes through `validateUrlWithDNS` then `secureFetchWithPinnedIP` from `@/lib/core/security/input-validation.server` (see `rss.ts`)
- Throw `PollFetchError(message, status, readPollRetryAfterMs(retryAfterHeader, body))` on a non-2xx source response, so `recordPollSourceFailure` logs a 4xx at `warn` and honors `Retry-After`
- Log through `ctx.logger` (already bound with `webhookId` and `pollId`, which equals `ctx.requestId`). Never add `{ requestId }` to a log line; the poll route's request context owns that field and overwrites it
- Keep every log message static, including the `message` argument to `recordPollSourceFailure` (it is logged as-is); ids and counts go in metadata. `microsoft-ad.ts` passes `'Error polling Microsoft Entra ID'`; older pollers such as `gmail.ts` and `google-calendar.ts` interpolate `${webhookId}` into messages, so don't copy their log lines
- To tell created from updated, prefer state you keep over timestamps: `google-drive.ts` stores `knownFileIds`, `microsoft-ad.ts` calls an object created when its `createdDateTime` is after the trigger started watching and it is not yet in `recentlyCreated`. `google-calendar.ts` treats `created` within 5s of `updated` as created, which mislabels an edit made in those 5s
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
    // A resource picker plus manual ID: one canonical pair, ids prefixed so they don't collide with the block's own fields
    { id: 'triggerProjectId', type: 'project-selector', title: 'Project', canonicalParamId: 'triggerProject', selectorKey: '{service}.projects', dependsOn: ['triggerCredentials'], mode: 'trigger' },
    { id: 'triggerManualProjectId', type: 'short-input', title: 'Project ID', canonicalParamId: 'triggerProject', mode: 'trigger-advanced' },
    // ... other service-specific config fields (dropdowns, inputs, switches) ...
    { id: 'triggerInstructions', type: 'text', title: 'Setup Instructions', hideFromPreview: true, mode: 'trigger', defaultValue: '...' },
  ],

  outputs: {
    // Must match the payload shape from processPolledWebhookEvent
  },
}
```

A `mode: 'trigger'` + `mode: 'trigger-advanced'` pair sharing a `canonicalParamId` is collapsed at deploy (`buildProviderConfig` in `lib/webhooks/deploy.ts`) to the active member's value under the canonical key, so a new handler reads `config.triggerProject` alone. `readCanonicalTriggerValue` (`lib/webhooks/polling/canonical.ts`) and its basic-first fallbacks exist only for rows deployed before the canonical key; don't use them in a new poller. Selector wiring is in the `add-selector` skill.

The `provider` is the polling provider ID. If the service also has path-delivered webhook triggers, give the poller its own provider ID (as Slack splits `slack` and `slack_app`): `apps/sim/triggers/constants.test.ts` fails when one provider owns both a polling trigger and path-delivered triggers, because polling membership makes the public trigger route reject the whole provider.

## Registration (4 places)

1. **`apps/sim/triggers/constants.ts`** — add provider to the `POLLING_PROVIDER_IDS` array (`POLLING_PROVIDERS` and the `PollingProvider` type derive from it)
2. **`apps/sim/lib/webhooks/polling/registry.ts`** — import handler, add to `POLLING_HANDLERS`
3. **`apps/sim/triggers/{service}/index.ts`** — barrel export: `export { {service}PollingTrigger } from './poller'`
4. **`apps/sim/triggers/registry.ts`** — import the trigger from `@/triggers/{service}`, add to `TRIGGER_REGISTRY`

Then wire it into the block like any trigger (see `apps/sim/blocks/blocks/rss.ts`): spread `...getTrigger('{service}_poller').subBlocks` into `subBlocks`, and set `triggers: { enabled: true, available: ['{service}_poller'] }`.

## Cron Job

Add the poll to `docker/crontab`, next to the existing polling jobs. The `simstudioai/cron` image runs that file under both Docker Compose and the Helm chart, so this one line schedules it everywhere. Put a `# <name>: <description>` comment directly above the line, or `bun run check:crontab` fails:

```text
# {service}-webhook-poll: Polls {Service} for the {Service} trigger
*/1 * * * * curl -fsS -m 60 -o /dev/null -H "Authorization: Bearer $CRON_SECRET" "$SIM_URL/api/webhooks/poll/{service}"
```

The job table in the self-hosting docs is generated from `docker/crontab`: run `bun run generate:self-hosting-docs` and commit the result, or `bun run check:self-hosting-docs` fails.

## Reference Implementations

- Simple: `apps/sim/lib/webhooks/polling/rss.ts` + `apps/sim/triggers/rss/poller.ts`
- Complex (OAuth, attachments): `apps/sim/lib/webhooks/polling/gmail.ts` + `apps/sim/triggers/gmail/poller.ts`
- Cursor-based (changes API): `apps/sim/lib/webhooks/polling/google-drive.ts`
- Timestamp-based: `apps/sim/lib/webhooks/polling/google-calendar.ts`
