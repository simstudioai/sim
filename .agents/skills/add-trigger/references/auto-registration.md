# Automatic Webhook Registration

Read when the service API can create and delete webhooks programmatically.

If the provider also has a manual mode where the user types `webhookSecret`, `signingSecret`, `secretToken`, or `eventTypes`, declare `createsSubscription(config)` too, returning whether this config registers a subscription. Without it, a redeploy that changes only one of those fields keeps the old value.

```typescript
import { createLogger } from '@sim/logger'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { getNotificationUrl, getProviderConfig } from '@/lib/webhooks/provider-subscription-utils'
import type { DeleteSubscriptionContext, SubscriptionContext, SubscriptionResult, WebhookProviderHandler } from '@/lib/webhooks/providers/types'

const logger = createLogger('{Service}Webhook')

export const {service}Handler: WebhookProviderHandler = {
  async createSubscription(ctx: SubscriptionContext): Promise<SubscriptionResult | undefined> {
    const config = getProviderConfig(ctx.webhook)
    const apiKey = config.apiKey as string
    if (!apiKey) throw new Error('{Service} API Key is required.')

    const res = await outboundFetch('https://api.{service}.com/webhooks', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: getNotificationUrl(ctx.webhook) }),
    })

    if (!res.ok) throw new Error(`{Service} error: ${res.status}`)
    const { id } = await readResponseJsonWithLimit<{ id?: unknown }>(res, {
      maxBytes: 1024 * 1024,
      label: '{Service} webhook creation response',
    })
    if (typeof id !== 'string' || !id) throw new Error('{Service} returned no webhook ID')
    return { providerConfigUpdates: { externalId: id } }
  },

  async deleteSubscription(ctx: DeleteSubscriptionContext): Promise<void> {
    try {
      const config = getProviderConfig(ctx.webhook)
      const { apiKey, externalId } = config as { apiKey?: string; externalId?: string }
      if (!apiKey || !externalId) throw new Error('Missing {Service} webhook deletion details')
      const res = await outboundFetch(`https://api.{service}.com/webhooks/${encodeURIComponent(externalId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${apiKey}` },
      })
      // Already gone counts as deleted.
      if (!res.ok && res.status !== 404) throw new Error(`{Service} error: ${res.status}`)
    } catch (error) {
      logger.warn('Failed to delete {Service} webhook (non-fatal)', error, { requestId: ctx.requestId })
      if (ctx.strict) throw error
    }
  },
}
```

- Throw from `createSubscription` — orchestration rolls back the DB webhook
- `deleteSubscription` logs a failure and returns, except under `ctx.strict`, where it rethrows so cleanup can retry; check `res.ok`, since `fetch` resolves on a 4xx or 5xx
- Return `{ providerConfigUpdates: { externalId } }` — orchestration merges into `providerConfig`
- Send provider calls through `outboundFetch`, never the global `fetch` (`check:organization-egress` scans `apps/sim/lib/webhooks`)
- Add `apiKey` field to `build{Service}ExtraFields` with `password: true` (trigger-only: a tool block's key is a saved token credential, `add-integration` → Token credentials)
