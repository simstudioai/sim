import { organizationWebhookEndpoint, permissions } from '@sim/db/schema'
import { inArray, sql } from 'drizzle-orm'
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
 */
export async function emitWorkspaceOrganizationChangeTx(
  executor: DbOrTx,
  changes: readonly WorkspaceOrganizationChange[]
): Promise<void> {
  const workspaceIdsByOrganization = new Map<string, Map<WorkspaceMemberEventType, string[]>>()
  const collect = (organizationId: string | null, type: WorkspaceMemberEventType, id: string) => {
    if (!organizationId) return
    const byType = workspaceIdsByOrganization.get(organizationId) ?? new Map()
    byType.set(type, [...(byType.get(type) ?? []), id])
    workspaceIdsByOrganization.set(organizationId, byType)
  }
  for (const change of changes) {
    if (change.fromOrganizationId === change.toOrganizationId) continue
    collect(change.fromOrganizationId, 'workspace.member.removed', change.workspaceId)
    collect(change.toOrganizationId, 'workspace.member.added', change.workspaceId)
  }
  for (const [organizationId, byType] of workspaceIdsByOrganization) {
    for (const [type, workspaceIds] of byType) {
      await emitForMembers(executor, organizationId, type, workspaceIds)
    }
  }
}

/**
 * One event per member of the workspaces, with the payload and subscription filter of the
 * `permissions` triggers in migration 0510: keep the two in step.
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
      AND EXISTS (
        SELECT 1 FROM ${organizationWebhookEndpoint}
        WHERE ${organizationWebhookEndpoint.organizationId} = ${organizationId}
          AND ${organizationWebhookEndpoint.status} = 'active'
          AND ${type}::text = ANY (${organizationWebhookEndpoint.eventTypes})
      )
  `)
}
