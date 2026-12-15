import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  organizationWebhookDelivery,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
} from '@sim/db/schema'
import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import type { V2OrganizationWebhookDelivery } from '@/lib/api/contracts/v2/organization-webhooks'
import {
  type CursorKey,
  keysetOrderBy,
  keysetPage,
  type ListSortOrder,
  preciseTimestampKey,
  preciseTimestampText,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'
import { deliveryWindowEnd, enqueueDeliveryAttemptTx } from '@/lib/organization-webhooks/deliveries'

const PENDING_UNIQUE_INDEX = 'organization_webhook_delivery_pending_unique'

type DeliveryStatus = V2OrganizationWebhookDelivery['status']

const deliveryColumns = {
  id: organizationWebhookDelivery.id,
  eventId: organizationWebhookDelivery.eventId,
  eventType: organizationWebhookEvent.type,
  status: organizationWebhookDelivery.status,
  attempts: organizationWebhookDelivery.attempts,
  nextAttemptAt: organizationWebhookDelivery.nextAttemptAt,
  expiresAt: organizationWebhookDelivery.expiresAt,
  lastAttemptAt: organizationWebhookDelivery.lastAttemptAt,
  lastResponseStatus: organizationWebhookDelivery.lastResponseStatus,
  lastError: organizationWebhookDelivery.lastError,
  completedAt: organizationWebhookDelivery.completedAt,
  redeliveryOfId: organizationWebhookDelivery.redeliveryOfId,
  createdAt: organizationWebhookDelivery.createdAt,
  createdAtCursor: preciseTimestampText(organizationWebhookDelivery.createdAt),
}

type DeliveryRecord = Omit<
  typeof organizationWebhookDelivery.$inferSelect,
  'endpointId' | 'organizationId' | 'requestedBy'
> & { eventType: string }
type DeliveryRow = DeliveryRecord & { createdAtCursor: string }

function presentDelivery(row: DeliveryRecord): V2OrganizationWebhookDelivery {
  return {
    id: row.id,
    eventId: row.eventId,
    eventType: row.eventType as V2OrganizationWebhookDelivery['eventType'],
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    lastResponseStatus: row.lastResponseStatus,
    lastError: row.lastError,
    completedAt: row.completedAt?.toISOString() ?? null,
    redeliveryOfId: row.redeliveryOfId,
    createdAt: row.createdAt.toISOString(),
  }
}

const deliveryKeys = [
  preciseTimestampKey(
    organizationWebhookDelivery.createdAt,
    (row: DeliveryRow) => row.createdAtCursor
  ),
  textKey(organizationWebhookDelivery.id, (row: DeliveryRow) => row.id),
]

async function assertEndpointInOrganization(organizationId: string, webhookId: string) {
  const [endpoint] = await db
    .select({ id: organizationWebhookEndpoint.id })
    .from(organizationWebhookEndpoint)
    .where(
      and(
        eq(organizationWebhookEndpoint.id, webhookId),
        eq(organizationWebhookEndpoint.organizationId, organizationId)
      )
    )
    .limit(1)
  if (!endpoint) throw new OrchestrationError('not_found', 'Webhook endpoint not found')
}

interface ListDeliveriesInput {
  organizationId: string
  webhookId: string
  status?: DeliveryStatus
  sortOrder: ListSortOrder
  limit: number
  cursorKeys?: CursorKey[]
}

/** One endpoint's deliveries, newest first by default, kept for 30 days. */
export const listOrganizationWebhookDeliveries = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.listDeliveries,
  async execute({ input }: { input: ListDeliveriesInput }) {
    await assertEndpointInOrganization(input.organizationId, input.webhookId)
    const rows = await db
      .select(deliveryColumns)
      .from(organizationWebhookDelivery)
      .innerJoin(
        organizationWebhookEvent,
        eq(organizationWebhookEvent.id, organizationWebhookDelivery.eventId)
      )
      .where(
        and(
          eq(organizationWebhookDelivery.endpointId, input.webhookId),
          eq(organizationWebhookDelivery.organizationId, input.organizationId),
          input.status ? eq(organizationWebhookDelivery.status, input.status) : undefined,
          resumeKeyset(deliveryKeys, input.cursorKeys, input.sortOrder)
        )
      )
      .orderBy(...keysetOrderBy(deliveryKeys, input.sortOrder))
      .limit(input.limit + 1)
    const page = keysetPage(deliveryKeys, rows, input.limit)
    return { data: page.data.map(presentDelivery), nextCursorKeys: page.nextCursorKeys }
  },
})

interface RedeliverInput {
  organizationId: string
  webhookId: string
  deliveryId: string
}

/**
 * Sends a delivery's event to its endpoint again, as a new delivery with the same event id and a
 * fresh 24-hour window. Refused while the endpoint is off or the event already has a pending
 * delivery to it.
 */
export const redeliverOrganizationWebhook = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.redeliver,
  async execute({
    principal,
    input,
    request,
  }: {
    principal: Principal
    input: RedeliverInput
    request?: OrchestrationRequestContext
  }): Promise<V2OrganizationWebhookDelivery> {
    try {
      return await db.transaction(async (tx) => {
        const [endpoint] = await tx
          .select({
            id: organizationWebhookEndpoint.id,
            status: organizationWebhookEndpoint.status,
          })
          .from(organizationWebhookEndpoint)
          .where(
            and(
              eq(organizationWebhookEndpoint.id, input.webhookId),
              eq(organizationWebhookEndpoint.organizationId, input.organizationId)
            )
          )
          .limit(1)
          .for('update')
        if (!endpoint) throw new OrchestrationError('not_found', 'Webhook endpoint not found')

        const [source] = await tx
          .select({
            eventId: organizationWebhookDelivery.eventId,
            eventType: organizationWebhookEvent.type,
          })
          .from(organizationWebhookDelivery)
          .innerJoin(
            organizationWebhookEvent,
            eq(organizationWebhookEvent.id, organizationWebhookDelivery.eventId)
          )
          .where(
            and(
              eq(organizationWebhookDelivery.id, input.deliveryId),
              eq(organizationWebhookDelivery.endpointId, endpoint.id)
            )
          )
          .limit(1)
        if (!source) throw new OrchestrationError('not_found', 'Delivery not found')
        if (endpoint.status !== 'active') {
          throw new OrchestrationError(
            'conflict',
            'Turn the webhook endpoint back on before redelivering to it'
          )
        }

        const now = new Date()
        const [created] = await tx
          .insert(organizationWebhookDelivery)
          .values({
            id: generateId(),
            eventId: source.eventId,
            endpointId: endpoint.id,
            organizationId: input.organizationId,
            nextAttemptAt: now,
            expiresAt: deliveryWindowEnd(now),
            redeliveryOfId: input.deliveryId,
            requestedBy: resolvePrincipalSubjectUserId(principal) ?? null,
          })
          .returning()
        await enqueueDeliveryAttemptTx(tx, created.id)
        await recordUseCaseAuditTx(
          tx,
          {
            operation: organizationWebhookOperations.redeliver,
            workspaceId: null,
            organizationId: input.organizationId,
            principal,
            request,
          },
          {
            workspaceId: null,
            action: AuditAction.ORGANIZATION_WEBHOOK_REDELIVERY_REQUESTED,
            resourceType: AuditResourceType.ORGANIZATION_WEBHOOK,
            resourceId: endpoint.id,
            description: 'Requested an organization webhook redelivery',
            metadata: {
              eventId: source.eventId,
              deliveryId: created.id,
              redeliveryOfId: input.deliveryId,
            },
          }
        )
        return presentDelivery({ ...created, eventType: source.eventType })
      })
    } catch (error) {
      if (
        getPostgresErrorCode(error) === '23505' &&
        getPostgresConstraintName(error) === PENDING_UNIQUE_INDEX
      ) {
        throw new OrchestrationError(
          'conflict',
          'A delivery of this event to this endpoint is already pending'
        )
      }
      /** The event was pruned between reading the delivery and inserting its redelivery. */
      if (getPostgresErrorCode(error) === '23503') {
        throw new OrchestrationError('not_found', 'Delivery not found')
      }
      throw error
    }
  },
})
