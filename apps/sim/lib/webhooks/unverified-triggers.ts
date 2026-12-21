import { db } from '@sim/db'
import { workflowBlocks } from '@sim/db/schema'
import { compareStrings } from '@sim/utils/string'
import { inArray } from 'drizzle-orm'
import type { UnverifiedTrigger } from '@/lib/api/contracts/deployments'
import { listPendingWebhookSubscriptionActivations } from '@/lib/webhooks/registration-store'
import {
  describeSubscriptionActivationFailure,
  readSubscriptionActivationFailure,
} from '@/lib/webhooks/subscription-activation'
import { getBlock } from '@/blocks/registry'

/**
 * Each trigger of the live version whose provider never confirmed its webhook and that Sim has
 * stopped retrying, with a message led by the block's name.
 */
export async function listUnverifiedTriggers(
  workflowId: string,
  deploymentVersionId: string
): Promise<UnverifiedTrigger[]> {
  const now = new Date()
  const pending = await listPendingWebhookSubscriptionActivations({
    workflowId,
    deploymentVersionId,
  })
  const unverified = pending.flatMap((row) => {
    const failure = readSubscriptionActivationFailure(row, now)
    return failure && row.blockId && row.provider
      ? [{ blockId: row.blockId, provider: row.provider, failure }]
      : []
  })
  if (unverified.length === 0) return []

  const blocks = await db
    .select({ id: workflowBlocks.id, name: workflowBlocks.name })
    .from(workflowBlocks)
    .where(
      inArray(
        workflowBlocks.id,
        unverified.map(({ blockId }) => blockId)
      )
    )
  const nameById = new Map(blocks.map((block) => [block.id, block.name]))
  return unverified
    .map(({ blockId, provider, failure }) => {
      const service = getBlock(provider)?.name ?? provider
      const name = nameById.get(blockId) ?? service
      return {
        blockId,
        message: `${name}: ${describeSubscriptionActivationFailure(failure, service)}`,
      }
    })
    .sort((left, right) => compareStrings(left.message, right.message))
}
