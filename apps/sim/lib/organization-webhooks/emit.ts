import { organizationWebhookEndpoint, permissions } from '@sim/db/schema'
import { and, eq, inArray, sql } from 'drizzle-orm'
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

/**
 * {@link emitOrganizationWebhookEventTx} for many events of one organization, in one statement.
 */
export async function emitOrganizationWebhookEventsTx<T extends OrganizationWebhookEventType>(
  executor: DbOrTx,
  organizationId: string,
  events: readonly { type: T; data: OrganizationWebhookEventData[T] }[]
): Promise<void> {
  if (events.length === 0) return
  await executor.execute(
    sql`SELECT enqueue_organization_webhook_event(${organizationId}::text, event->>'type', event->'data') FROM jsonb_array_elements(${JSON.stringify(events)}::jsonb) AS event`
  )
}

/** A workspace leaving one organization for another, or joining or leaving one from none. */
export interface WorkspaceOrganizationChange {
  workspaceId: string
  fromOrganizationId: string | null
  toOrganizationId: string | null
}

type WorkspaceMemberEventType = Extract<OrganizationWebhookEventType, `workspace.member.${string}`>

/**
 * Announces the members a workspace carries across an organization change: removed to the
 * organization it leaves, added to the one it joins. Moving rewrites `workspace.organization_id`
 * and no `permissions` row, so the triggers see nothing. Call it in the transaction that does the
 * rewrite: grants and removals before or after it reach the organization the workspace had then.
 * Each added event carries the member's permission at the rewrite; a later change to it in the
 * same transaction sends nothing, as permission changes never do.
 *
 * Organizations without a subscribed endpoint cost one read and nothing else; one registered
 * after that read only receives events from then on.
 */
export async function emitWorkspaceOrganizationChangeTx(
  executor: DbOrTx,
  changes: readonly WorkspaceOrganizationChange[]
): Promise<void> {
  const moved = changes.filter((change) => change.fromOrganizationId !== change.toOrganizationId)
  const organizationIds = [
    ...new Set(moved.flatMap((change) => [change.fromOrganizationId, change.toOrganizationId])),
  ].filter((id): id is string => id !== null)
  if (organizationIds.length === 0) return
  const endpoints = await executor
    .select({
      organizationId: organizationWebhookEndpoint.organizationId,
      eventTypes: organizationWebhookEndpoint.eventTypes,
    })
    .from(organizationWebhookEndpoint)
    .where(
      and(
        inArray(organizationWebhookEndpoint.organizationId, organizationIds),
        eq(organizationWebhookEndpoint.status, 'active')
      )
    )
  const subscribed = new Set(
    endpoints.flatMap(({ organizationId, eventTypes }) =>
      eventTypes.map((type) => `${organizationId}:${type}`)
    )
  )

  const workspaceIdsByEvent = new Map<
    string,
    { organizationId: string; type: WorkspaceMemberEventType; workspaceIds: string[] }
  >()
  const collect = (organizationId: string | null, type: WorkspaceMemberEventType, id: string) => {
    const key = `${organizationId}:${type}`
    if (!organizationId || !subscribed.has(key)) return
    const group = workspaceIdsByEvent.get(key) ?? { organizationId, type, workspaceIds: [] }
    group.workspaceIds.push(id)
    workspaceIdsByEvent.set(key, group)
  }
  for (const change of moved) {
    collect(change.fromOrganizationId, 'workspace.member.removed', change.workspaceId)
    collect(change.toOrganizationId, 'workspace.member.added', change.workspaceId)
  }
  if (workspaceIdsByEvent.size === 0) return

  /**
   * Holds the carried members until commit. A removal that has deleted one but not committed is
   * waited for and then left out, its trigger having told the old organization; one that comes
   * later waits for the move and tells the new one. A separate statement, because a locking read
   * would evaluate the emit before it waited.
   */
  await executor
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        inArray(permissions.entityId, [
          ...new Set([...workspaceIdsByEvent.values()].flatMap((group) => group.workspaceIds)),
        ])
      )
    )
    .for('share')
  for (const { organizationId, type, workspaceIds } of workspaceIdsByEvent.values()) {
    await emitForMembers(executor, organizationId, type, workspaceIds)
  }
}

/**
 * One event per member of the workspaces, with the payload of the `permissions` triggers in
 * migration 0510: keep the two in step. The SQL function skips it if no endpoint subscribes.
 */
async function emitForMembers(
  executor: DbOrTx,
  organizationId: string,
  type: WorkspaceMemberEventType,
  workspaceIds: readonly string[]
): Promise<void> {
  const data =
    type === 'workspace.member.added'
      ? sql`jsonb_build_object('workspaceId', ${permissions.entityId}, 'userId', ${permissions.userId}, 'permission', ${permissions.permissionType}::text)`
      : sql`jsonb_build_object('workspaceId', ${permissions.entityId}, 'userId', ${permissions.userId})`
  await executor.execute(sql`
    SELECT enqueue_organization_webhook_event(${organizationId}::text, ${type}::text, ${data})
    FROM ${permissions}
    WHERE ${permissions.entityType} = 'workspace'
      AND ${inArray(permissions.entityId, [...workspaceIds])}
  `)
}
