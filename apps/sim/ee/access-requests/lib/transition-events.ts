import type { permissionAccessRequest } from '@sim/db/schema'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbOrTx } from '@/lib/db/types'
import { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks/emit'
import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
} from '@/ee/access-requests/lib/notification-events'
import { storedAccessRequestTargetSchema } from '@/ee/access-requests/lib/schemas'

type AccessRequestRow = typeof permissionAccessRequest.$inferSelect

/**
 * Queues what follows an access request entering or leaving `pending`, in the transaction that
 * wrote `row`: the email notification and the organization webhook event. A new pending request
 * is `access_request.created`; every exit from pending (fulfilled, declined, cancelled or closed)
 * is `access_request.decided`.
 */
export async function enqueueAccessRequestTransitionTx(
  executor: DbOrTx,
  row: AccessRequestRow
): Promise<void> {
  if (row.status === 'pending') {
    await enqueueOutboxEvent(executor, PERMISSION_ACCESS_REQUEST_CREATED_EVENT, {
      requestId: row.id,
    })
    await emitOrganizationWebhookEventTx(executor, {
      organizationId: row.organizationId,
      type: 'access_request.created',
      data: {
        accessRequest: {
          id: row.id,
          requesterId: row.requesterId,
          workspaceId: row.workspaceId,
          target: storedAccessRequestTargetSchema.parse(row.target),
          status: 'pending',
          createdAt: row.createdAt.toISOString(),
        },
      },
    })
    return
  }

  await enqueueOutboxEvent(executor, PERMISSION_ACCESS_REQUEST_DECIDED_EVENT, {
    requestId: row.id,
  })
  await emitOrganizationWebhookEventTx(executor, {
    organizationId: row.organizationId,
    type: 'access_request.decided',
    data: {
      accessRequest: {
        id: row.id,
        requesterId: row.requesterId,
        workspaceId: row.workspaceId,
        status: row.status,
        decidedBy: row.decidedBy,
        decidedAt: (row.decidedAt ?? row.updatedAt).toISOString(),
      },
    },
  })
}
