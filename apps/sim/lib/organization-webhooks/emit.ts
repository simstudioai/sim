import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type {
  OrganizationWebhookEventData,
  OrganizationWebhookEventType,
} from '@/lib/organization-webhooks/events'

/**
 * Records an organization event in the caller's transaction, so a rolled-back change sends
 * nothing. It goes through the same SQL function the `permissions` triggers call, which does
 * nothing unless an active endpoint of the organization subscribes to `type`. Returns the event
 * id, or null when nothing subscribes.
 */
export async function emitOrganizationWebhookEventTx<T extends OrganizationWebhookEventType>(
  executor: DbOrTx,
  event: { organizationId: string; type: T; data: OrganizationWebhookEventData[T] }
): Promise<string | null> {
  const [row] = await executor.execute<{ id: string | null }>(
    sql`SELECT enqueue_organization_webhook_event(${event.organizationId}::text, ${event.type}::text, ${JSON.stringify(event.data)}::jsonb) AS id`
  )
  return row?.id ?? null
}
