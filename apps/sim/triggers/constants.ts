/**
 * Trigger-related subblock IDs that represent runtime metadata. They should remain
 * in the workflow state but must not be modified or cleared by diff operations.
 *
 * Note: 'triggerConfig' is included because it is an aggregate of the individual
 * trigger field subblocks, which are compared separately — comparing the
 * aggregate too would double-count them.
 *
 * It is also a write guard: the workflow edit operations reject writes to these
 * ids, which is what stops an agent resurrecting the modal-era aggregate. Do not remove
 * an entry here on the grounds that the comparison no longer needs it.
 */
export const TRIGGER_RUNTIME_SUBBLOCK_IDS: string[] = [
  'webhookId',
  'triggerPath',
  'triggerConfig',
  'triggerId',
]

/**
 * Synthesized read-only field exposing a webhook trigger block's public URL in the
 * copilot's read view of workflow state (see sanitizeForCopilot). The URL is derived
 * at read time — it is never persisted — and the workflow edit operations reject writes to it.
 *
 * Deliberately NOT 'webhookUrl': that id is a real user-editable subblock on some
 * action blocks (e.g. Vercel's create_webhook target URL).
 */
export const TRIGGER_WEBHOOK_URL_FIELD = 'triggerWebhookUrl'

/**
 * Derived, read-only input surfaced on copilot reads of trigger blocks that
 * route by CREDENTIAL rather than a per-workflow webhook URL (e.g. Slack v2's
 * `slack_oauth`). Explains where events actually arrive — a custom bot's
 * per-credential Request URL or the shared Sim-app endpoint — so the copilot
 * can answer "where do I point Slack?" without inventing a field. Never
 * stored; rejected on write like {@link TRIGGER_WEBHOOK_URL_FIELD}.
 */
export const TRIGGER_ROUTING_FIELD = 'triggerRouting'

/**
 * Maximum number of consecutive failures before a trigger (schedule/webhook) is auto-disabled.
 * This prevents runaway errors from continuously executing failing workflows.
 */
export const MAX_CONSECUTIVE_FAILURES = 100

const POLLING_PROVIDER_IDS = [
  'gmail',
  'google-calendar',
  'google-drive',
  'google-sheets',
  'hubspot',
  'imap',
  'microsoft-ad',
  'outlook',
  'rss',
] as const

/** A polling provider. `POLLING_HANDLERS` must key exactly these, which its type enforces. */
export type PollingProvider = (typeof POLLING_PROVIDER_IDS)[number]

/**
 * Set of webhook provider names that use polling-based triggers.
 * Mirrors the `polling: true` flag on TriggerConfig entries.
 * Used to route execution: polling providers use the full job queue
 * (Trigger.dev), non-polling providers execute inline.
 */
export const POLLING_PROVIDERS = new Set<string>(POLLING_PROVIDER_IDS)

export function isPollingWebhookProvider(provider: string | null): boolean {
  return provider !== null && POLLING_PROVIDERS.has(provider)
}

/**
 * Providers whose triggers fire internally (table row events, Sim workspace
 * events) rather than via external HTTP webhooks. Their webhook rows still
 * register a path, so the public trigger route must reject deliveries to
 * them — otherwise anyone with the block ID could forge events.
 */
export const INTERNAL_TRIGGER_PROVIDERS = new Set(['credential-group', 'sim', 'table'])

export function isInternalTriggerProvider(provider: string | null): boolean {
  return provider !== null && INTERNAL_TRIGGER_PROVIDERS.has(provider)
}

/**
 * The Generic Webhook trigger: a URL anyone holding it can call to start a run. It is the one
 * trigger a permission group's `disableWebhookTriggers` withholds, on deploy and on resume alike;
 * provider triggers (Slack, GitHub), polling triggers and internal triggers are not governed by it.
 */
export const GENERIC_WEBHOOK_TRIGGER_ID = 'generic_webhook'
const GENERIC_WEBHOOK_PROVIDER = 'generic'

/**
 * Whether a trigger is the Generic Webhook trigger, from whichever identity the caller holds: the
 * trigger id a block deploys as, or the provider and stored trigger id of its webhook row.
 */
export function isGenericWebhookTrigger(trigger: {
  triggerId?: unknown
  provider?: string | null
}): boolean {
  return (
    trigger.triggerId === GENERIC_WEBHOOK_TRIGGER_ID ||
    trigger.provider === GENERIC_WEBHOOK_PROVIDER
  )
}
