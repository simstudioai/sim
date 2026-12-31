import { AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { organizationWebhookEndpoint } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import {
  recordUseCaseAuditTx,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application/authorized-workspace-use-case'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

export interface OrganizationWebhookEndpointInput {
  organizationId: string
  webhookId: string
}

/**
 * The organization's endpoint, row-locked when `forUpdate`. One belonging to another organization
 * is not found, the same as one that does not exist.
 */
export async function loadOrganizationWebhookEndpoint(
  executor: DbOrTx,
  { organizationId, webhookId }: OrganizationWebhookEndpointInput,
  options: { forUpdate?: boolean } = {}
): Promise<typeof organizationWebhookEndpoint.$inferSelect> {
  const query = executor
    .select()
    .from(organizationWebhookEndpoint)
    .where(
      and(
        eq(organizationWebhookEndpoint.id, webhookId),
        eq(organizationWebhookEndpoint.organizationId, organizationId)
      )
    )
    .limit(1)
  const [row] = options.forUpdate ? await query.for('update') : await query
  if (!row) throw new OrchestrationError('not_found', 'Webhook endpoint not found')
  return row
}

/** Records an organization-level webhook audit entry in the transaction that makes it true. */
export function recordOrganizationWebhookAuditTx(
  tx: DbTransaction,
  operation: OrganizationOperation,
  scope: { organizationId: string; principal: Principal; request?: OrchestrationRequestContext },
  entry: Omit<WorkspaceUseCaseAuditEntry, 'workspaceId' | 'resourceType'>
): Promise<void> {
  return recordUseCaseAuditTx(
    tx,
    { operation, workspaceId: null, ...scope },
    { ...entry, workspaceId: null, resourceType: AuditResourceType.ORGANIZATION_WEBHOOK }
  )
}
