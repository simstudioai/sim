import type { webhook } from '@sim/db/schema'
import { toRecord } from '@sim/utils/object'
import { SYSTEM_SUBBLOCK_IDS } from '@sim/workflow-types/blocks'
import type { WebhookData } from '@/lib/api/contracts/webhooks'
import { isTriggerValid } from '@/triggers'
import { TRIGGER_REGISTRY } from '@/triggers/registry'
import type { TriggerConfig } from '@/triggers/types'

type WebhookRow = typeof webhook.$inferSelect

/** Names every field the contract declares, so one added there and not presented fails to compile. */
type PresentedWebhook = { [Field in keyof Required<WebhookData>]: WebhookData[Field] }

/**
 * Config keys a response carries although no trigger field declares them: the trigger and account
 * the webhook runs as, and settings older editors saved that deliveries and polls still apply. The
 * editor copies the answer into the draft the next deploy builds on, so a key left out here is
 * dropped or, if the provider stored it, makes every redeploy recreate the webhook.
 */
const UNDECLARED_CONFIG_KEYS = [
  'triggerId',
  'credentialId',
  // Generic webhook IP allowlist and Google Forms form id.
  'allowedIps',
  'formId',
  // Mail pollers: raw-email switch, batch size and interval.
  'includeRawEmail',
  'maxEmailsPerPoll',
  'pollingInterval',
]

/**
 * The webhook's trigger, or all of its provider's when it names none that Sim has. Read as declared:
 * `getTrigger` suffixes the ids of UI fields, which `SYSTEM_SUBBLOCK_IDS` would then not match.
 */
function webhookTriggers(triggerId: unknown, provider: string | null): TriggerConfig[] {
  return typeof triggerId === 'string' && isTriggerValid(triggerId)
    ? [TRIGGER_REGISTRY[triggerId]]
    : Object.values(TRIGGER_REGISTRY).filter((trigger) => trigger.provider === provider)
}

/**
 * The part of a stored config a response may carry: the trigger's own fields, except its `password`
 * fields and its UI fields (a setup script can hold a secret), but with the key a provider-wide
 * webhook URL is built from. A key no field declares, such as a secret or a cursor a provider
 * handler writes, stays on the server.
 */
function presentProviderConfig({ provider, providerConfig }: WebhookRow): Record<string, unknown> {
  const config = toRecord(providerConfig)
  const keys = new Set(UNDECLARED_CONFIG_KEYS)
  for (const { subBlocks } of webhookTriggers(config.triggerId, provider)) {
    for (const { id, password, providerWebhookUrl } of subBlocks) {
      if (!password && !SYSTEM_SUBBLOCK_IDS.includes(id)) keys.add(id)
      if (providerWebhookUrl) keys.add(providerWebhookUrl.routingKeySubBlockId)
    }
  }
  const presented = Object.fromEntries(Object.entries(config).filter(([key]) => keys.has(key)))
  // The old Airtable editor saved full record data as `includeCellValuesInFieldIds: 'all'`. Present
  // it as the switch it became, so the switch shows it and turning the switch off takes effect.
  if (config.includeCellValuesInFieldIds === 'all' && presented.includeCellValues === undefined) {
    presented.includeCellValues = true
  }
  return presented
}

/** The webhook every response carries, whatever the caller's role. */
export function presentWebhook(row: WebhookRow): PresentedWebhook {
  return {
    id: row.id,
    blockId: row.blockId,
    provider: row.provider,
    path: row.path ?? undefined,
    providerConfig: presentProviderConfig(row),
    isActive: row.isActive,
  }
}

/** One entry of a webhook read: the webhook and the workflow it belongs to. */
export function presentWebhookWithWorkflow<W>(item: { webhook: WebhookRow; workflow: W }) {
  return { webhook: presentWebhook(item.webhook), workflow: item.workflow }
}
