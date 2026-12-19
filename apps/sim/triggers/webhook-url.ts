import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { buildSubBlockValues } from '@/lib/workflows/subblocks/visibility'
import { getBlock } from '@/blocks/registry'
import type { BlockState } from '@/stores/workflows/workflow/types'
import { getTrigger, isTriggerValid } from '@/triggers'
import { isGenericWebhookTrigger } from '@/triggers/constants'

function subBlockValue(block: BlockState, subBlockId: string): unknown {
  return block.subBlocks?.[subBlockId]?.value
}

/**
 * The trigger a block deploys as, or undefined when it is not acting as one.
 *
 * A dedicated trigger block IS its trigger; a tool block flipped into trigger mode names one via
 * `selectedTriggerId` / `triggerId`, falling back to the first trigger its config declares
 * available. Single-sourced here because the webhook deploy path and anything reasoning about a
 * block's delivery must agree on the answer - two resolutions would let a block deploy as one
 * trigger while another layer classified it as a different one.
 */
export function resolveBlockTriggerId(block: BlockState): string | undefined {
  const blockConfig = getBlock(block.type)

  if (blockConfig?.category === 'triggers' && isTriggerValid(block.type)) {
    return block.type
  }

  if (!block.triggerMode) {
    return undefined
  }

  const selectedTriggerId = subBlockValue(block, 'selectedTriggerId')
  if (typeof selectedTriggerId === 'string' && isTriggerValid(selectedTriggerId)) {
    return selectedTriggerId
  }

  const storedTriggerId = subBlockValue(block, 'triggerId')
  if (typeof storedTriggerId === 'string' && isTriggerValid(storedTriggerId)) {
    return storedTriggerId
  }

  if (blockConfig?.triggers?.enabled) {
    const configuredTriggerId =
      typeof selectedTriggerId === 'string' ? selectedTriggerId : undefined
    if (configuredTriggerId && isTriggerValid(configuredTriggerId)) {
      return configuredTriggerId
    }

    const available = blockConfig.triggers?.available?.[0]
    if (available && isTriggerValid(available)) {
      return available
    }
  }

  return undefined
}

/** A block that deploys as a Generic Webhook trigger, and the trigger it deploys as. */
export interface WebhookTriggerBlock {
  blockId: string
  triggerId: string
}

/**
 * The Generic Webhook triggers deploying `blocks` registers: every enabled block that resolves to
 * the trigger {@link isGenericWebhookTrigger} names, by the same resolution the deploy's webhook
 * registration uses (`lib/webhooks/deploy`), so a gate on this answer covers every such row that
 * registration writes.
 */
export function genericWebhookTriggerBlocks(
  blocks: Record<string, BlockState>
): WebhookTriggerBlock[] {
  const triggers: WebhookTriggerBlock[] = []
  for (const block of Object.values(blocks)) {
    if (!block || block.enabled === false) continue
    const triggerId = resolveBlockTriggerId(block)
    if (
      triggerId !== undefined &&
      isTriggerValid(triggerId) &&
      isGenericWebhookTrigger({ triggerId, provider: getTrigger(triggerId).provider })
    ) {
      triggers.push({ blockId: block.id, triggerId })
    }
  }
  return triggers
}

/**
 * The webhook provider a block's events arrive under, or null when it is not a trigger.
 *
 * This is the identity an inbound request is verified against: a path served by a `slack` webhook
 * authenticates Slack's signature and parses Slack's event shape. Two triggers of DIFFERENT
 * providers can therefore never share a URL meaningfully, however similar they look.
 */
export function resolveBlockTriggerProvider(block: BlockState): string | null {
  const triggerId = resolveBlockTriggerId(block)
  if (!triggerId || !isTriggerValid(triggerId)) return null
  return getTrigger(triggerId).provider ?? null
}

/**
 * Whether this block advertises a public webhook URL - one an external system POSTs to at
 * `/api/webhooks/trigger/<path>`.
 *
 * The marker is the `useWebhookUrl` sub-block: the field that renders the copyable URL in the
 * block's own config. If the UI shows a URL for a block, that is a URL someone could have pasted
 * into Slack or a provider console; if it does not, there is nothing external pointing at it.
 * That makes this the right question for anything reasoning about "would changing this break a
 * caller" - which is why the copilot's read view and the fork sync both ask it here rather than
 * re-deriving it.
 *
 * Deliberately NOT derived from the trigger definition. Neither declarative flag separates the
 * families cleanly: `polling` is set on 8 of the trigger defs while several pollers omit it, and
 * `webhook` is set on ~345 including `slack_oauth`, which routes by `routingKey` on a shared
 * endpoint and has no per-workflow URL at all.
 *
 * Condition-aware on purpose: a multi-trigger block namespaces one URL field per trigger id, each
 * gated on `selectedTriggerId`, so a block currently configured with a POLLING trigger correctly
 * reports false even though its config declares a URL field for a sibling trigger.
 */
export function blockAdvertisesWebhookUrl(block: BlockState): boolean {
  const blockConfig = getBlock(block.type)
  if (!blockConfig) return false

  const actsAsTrigger = blockConfig.category === 'triggers' || block.triggerMode === true
  if (!actsAsTrigger) return false

  const values = buildSubBlockValues(block.subBlocks || {})
  return blockConfig.subBlocks.some(
    (subBlock) =>
      subBlock.useWebhookUrl === true && evaluateSubBlockCondition(subBlock.condition, values)
  )
}
