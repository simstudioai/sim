import type { webhook } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { workflowWorkspaceNotRetired } from '@/lib/workspaces/retirement/state'

type WebhookDeliveryColumns = Pick<typeof webhook, 'archivedAt' | 'isActive' | 'workflowId'>

export type LegacyWebhookDeliveryPolicy = 'active_unarchived' | 'active_only'

/**
 * Builds the current webhook-row delivery predicate without assuming future lifecycle columns.
 *
 * Most delivery consumers exclude archived rows and webhooks in a retired workspace. The
 * active-only policy exists solely to preserve legacy consumers that historically scanned archived
 * active rows, such as subscription renewal, which must also keep renewing while a workspace is
 * retired so its subscriptions are still live when it is restored.
 */
export function deliverableWebhookPredicate(
  columns: WebhookDeliveryColumns,
  policy: LegacyWebhookDeliveryPolicy = 'active_unarchived',
  options: {
    /**
     * Push deliveries still resolve a retired workspace's webhooks: admission then refuses them
     * with a code each provider's `acknowledgeAdmissionRejections` answers, as for a usage limit.
     */
    includeRetiredWorkspaces?: boolean
  } = {}
) {
  const activePredicate = eq(columns.isActive, true)
  if (policy === 'active_only') return activePredicate
  return and(
    activePredicate,
    isNull(columns.archivedAt),
    options.includeRetiredWorkspaces ? undefined : workflowWorkspaceNotRetired(columns.workflowId)
  )
}
