import { AuditAction } from '@sim/audit'
import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { organizationWebhookEndpoint } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, asc, count, eq } from 'drizzle-orm'
import type {
  V2CreateOrganizationWebhookBody,
  V2OrganizationWebhook,
  V2OrganizationWebhookWithSecret,
  V2UpdateOrganizationWebhookBody,
} from '@/lib/api/contracts/v2/organization-webhooks'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { encryptSecret } from '@/lib/core/security/encryption'
import { validateUrlWithDNS } from '@/lib/core/security/input-validation.server'
import { acquireAdvisoryXactLock, withLockTimeout } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'
import {
  loadOrganizationWebhookEndpoint,
  type OrganizationWebhookEndpointInput,
  recordOrganizationWebhookAuditTx,
} from '@/lib/organization-webhooks/application/scope'
import {
  cancelPendingDeliveriesTx,
  enqueueEndpointDrainTx,
  restartEndpointQueueTx,
} from '@/lib/organization-webhooks/deliveries'
import { assertOrganizationWebhooksEntitled } from '@/lib/organization-webhooks/entitlement'
import { MAX_ORGANIZATION_WEBHOOK_ENDPOINTS } from '@/lib/organization-webhooks/events'
import { generateOrganizationWebhookSecret } from '@/lib/organization-webhooks/signing'

/** How long a rotated-out secret keeps signing alongside the new one, unless expired at once. */
const PREVIOUS_SECRET_TTL_MS = 24 * 60 * 60_000
const ENDPOINT_LIMIT_LOCK_TIMEOUT_MS = 5_000

type EndpointRow = typeof organizationWebhookEndpoint.$inferSelect

interface OrganizationInput {
  organizationId: string
}
type EndpointInput = OrganizationWebhookEndpointInput
type CreateEndpointInput = V2CreateOrganizationWebhookBody & OrganizationInput
type UpdateEndpointInput = V2UpdateOrganizationWebhookBody & EndpointInput

function presentEndpoint(row: EndpointRow): V2OrganizationWebhook {
  return {
    id: row.id,
    url: row.url,
    description: row.description,
    eventTypes: row.eventTypes as V2OrganizationWebhook['eventTypes'],
    enabled: row.status === 'active',
    disabledReason: row.disabledReason,
    disabledAt: row.disabledAt?.toISOString() ?? null,
    failingSince: row.failingSince?.toISOString() ?? null,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    secretRotatedAt: row.secretRotatedAt?.toISOString() ?? null,
    previousSecretExpiresAt:
      row.previousSecretExpiresAt && row.previousSecretExpiresAt > new Date()
        ? row.previousSecretExpiresAt.toISOString()
        : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** The URL as audit entries record it: its origin only, since a path or query can carry a token. */
function auditableUrl(url: string): string {
  return new URL(url).origin
}

/** The same private-network and scheme checks every outbound request to the URL will get. */
async function assertDeliverableUrl(url: string): Promise<void> {
  const result = await validateUrlWithDNS(url, 'url', 'configuredEndpoint')
  if (!result.isValid) throw new OrchestrationError('validation', result.error)
}

/** Serializes registering an organization's endpoints, for the cap and for deleting them all. */
function lockOrganizationEndpointsTx(tx: DbTransaction, organizationId: string): Promise<void> {
  return withLockTimeout(tx, ENDPOINT_LIMIT_LOCK_TIMEOUT_MS, () =>
    acquireAdvisoryXactLock(tx, 'organization_webhooks', `organization-webhooks:${organizationId}`)
  )
}

/**
 * Deletes every endpoint of an organization that is about to be deleted, with their deliveries.
 * Run it first in that transaction: with no endpoint left, nothing the rest of it does records an
 * event, and the lock keeps a new endpoint from being registered until it commits.
 */
export async function deleteOrganizationWebhookEndpointsTx(
  tx: DbTransaction,
  organizationId: string
): Promise<void> {
  await lockOrganizationEndpointsTx(tx, organizationId)
  await tx
    .delete(organizationWebhookEndpoint)
    .where(eq(organizationWebhookEndpoint.organizationId, organizationId))
}

export const listOrganizationWebhooks = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.list,
  async execute({ input }: { input: OrganizationInput }) {
    const rows = await db
      .select()
      .from(organizationWebhookEndpoint)
      .where(eq(organizationWebhookEndpoint.organizationId, input.organizationId))
      .orderBy(asc(organizationWebhookEndpoint.createdAt), asc(organizationWebhookEndpoint.id))
      .limit(MAX_ORGANIZATION_WEBHOOK_ENDPOINTS)
    return rows.map(presentEndpoint)
  },
})

export const getOrganizationWebhook = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.read,
  async execute({ input }: { input: EndpointInput }) {
    return presentEndpoint(await loadOrganizationWebhookEndpoint(db, input))
  },
})

export const createOrganizationWebhook = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.create,
  async authorizeResource({ input }: { input: CreateEndpointInput }) {
    await assertOrganizationWebhooksEntitled(input.organizationId)
  },
  async execute({
    principal,
    input,
    request,
  }: {
    principal: Principal
    input: CreateEndpointInput
    request?: OrchestrationRequestContext
  }): Promise<V2OrganizationWebhookWithSecret> {
    await assertDeliverableUrl(input.url)
    const secret = generateOrganizationWebhookSecret()
    const { encrypted } = await encryptSecret(secret)
    const row = await db.transaction(async (tx) => {
      await lockOrganizationEndpointsTx(tx, input.organizationId)
      const [existing] = await tx
        .select({ total: count() })
        .from(organizationWebhookEndpoint)
        .where(eq(organizationWebhookEndpoint.organizationId, input.organizationId))
      if ((existing?.total ?? 0) >= MAX_ORGANIZATION_WEBHOOK_ENDPOINTS) {
        throw new OrchestrationError(
          'conflict',
          `An organization can register at most ${MAX_ORGANIZATION_WEBHOOK_ENDPOINTS} webhook endpoints`
        )
      }
      const [created] = await tx
        .insert(organizationWebhookEndpoint)
        .values({
          id: generateId(),
          organizationId: input.organizationId,
          url: input.url,
          description: input.description || null,
          eventTypes: input.eventTypes,
          encryptedSecret: encrypted,
          createdBy: resolvePrincipalSubjectUserId(principal) ?? null,
        })
        .returning()
      await recordOrganizationWebhookAuditTx(
        tx,
        organizationWebhookOperations.create,
        { organizationId: input.organizationId, principal, request },
        {
          action: AuditAction.ORGANIZATION_WEBHOOK_CREATED,
          resourceId: created.id,
          resourceName: auditableUrl(created.url),
          description: 'Registered an organization webhook endpoint',
          metadata: { url: auditableUrl(created.url), eventTypes: created.eventTypes },
        }
      )
      return created
    })
    return { ...presentEndpoint(row), secret }
  },
})

export const updateOrganizationWebhook = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.update,
  async authorizeResource({ input }: { input: UpdateEndpointInput }) {
    /** Turning an endpoint off stays open to a lapsed plan, like deleting it. */
    const onlyDisables =
      input.enabled === false &&
      input.url === undefined &&
      input.eventTypes === undefined &&
      input.description === undefined
    if (!onlyDisables) await assertOrganizationWebhooksEntitled(input.organizationId)
  },
  async execute({ principal, input, request }): Promise<V2OrganizationWebhook> {
    if (input.url !== undefined) await assertDeliverableUrl(input.url)
    const row = await db.transaction(async (tx) => {
      const current = await loadOrganizationWebhookEndpoint(tx, input, { forUpdate: true })
      const now = new Date()
      const disabling = input.enabled === false && current.status === 'active'
      const enabling = input.enabled === true && current.status === 'disabled'
      const urlChanged = input.url !== undefined && input.url !== current.url
      const [updated] = await tx
        .update(organizationWebhookEndpoint)
        .set({
          ...(urlChanged ? { url: input.url, failingSince: null, lastFailureAt: null } : {}),
          ...(input.eventTypes !== undefined ? { eventTypes: input.eventTypes } : {}),
          ...(input.description !== undefined ? { description: input.description || null } : {}),
          ...(disabling ? { status: 'disabled', disabledReason: 'manual', disabledAt: now } : {}),
          ...(enabling
            ? {
                status: 'active',
                disabledReason: null,
                disabledAt: null,
                failingSince: null,
                lastFailureAt: null,
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(organizationWebhookEndpoint.id, current.id))
        .returning()
      if (disabling) await cancelPendingDeliveriesTx(tx, current.id, now)
      if (enabling) await enqueueEndpointDrainTx(tx, current.id, { now: true })
      else if (urlChanged && updated.status === 'active') {
        await restartEndpointQueueTx(tx, current.id, now)
      }
      await recordOrganizationWebhookAuditTx(
        tx,
        organizationWebhookOperations.update,
        { organizationId: input.organizationId, principal, request },
        {
          action: AuditAction.ORGANIZATION_WEBHOOK_UPDATED,
          resourceId: updated.id,
          resourceName: auditableUrl(updated.url),
          description: 'Updated an organization webhook endpoint',
          metadata: {
            ...(input.url !== undefined ? { url: auditableUrl(updated.url) } : {}),
            ...(input.eventTypes !== undefined ? { eventTypes: updated.eventTypes } : {}),
            ...(input.description !== undefined ? { descriptionChanged: true } : {}),
            ...(input.enabled !== undefined ? { enabled: updated.status === 'active' } : {}),
          },
        }
      )
      return updated
    })
    return presentEndpoint(row)
  },
})

export const deleteOrganizationWebhook = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.delete,
  async execute({
    principal,
    input,
    request,
  }: {
    principal: Principal
    input: EndpointInput
    request?: OrchestrationRequestContext
  }): Promise<{ id: string }> {
    return db.transaction(async (tx) => {
      const [deleted] = await tx
        .delete(organizationWebhookEndpoint)
        .where(
          and(
            eq(organizationWebhookEndpoint.id, input.webhookId),
            eq(organizationWebhookEndpoint.organizationId, input.organizationId)
          )
        )
        .returning({ id: organizationWebhookEndpoint.id, url: organizationWebhookEndpoint.url })
      if (!deleted) throw new OrchestrationError('not_found', 'Webhook endpoint not found')
      await recordOrganizationWebhookAuditTx(
        tx,
        organizationWebhookOperations.delete,
        { organizationId: input.organizationId, principal, request },
        {
          action: AuditAction.ORGANIZATION_WEBHOOK_DELETED,
          resourceId: deleted.id,
          resourceName: auditableUrl(deleted.url),
          description: 'Deleted an organization webhook endpoint',
        }
      )
      return { id: deleted.id }
    })
  },
})

export const rotateOrganizationWebhookSecret = defineAuthorizedOrganizationUseCase({
  operation: organizationWebhookOperations.rotateSecret,
  async execute({
    principal,
    input,
    request,
  }: {
    principal: Principal
    input: EndpointInput & { expirePreviousNow?: boolean }
    request?: OrchestrationRequestContext
  }): Promise<V2OrganizationWebhookWithSecret> {
    const secret = generateOrganizationWebhookSecret()
    const { encrypted } = await encryptSecret(secret)
    const row = await db.transaction(async (tx) => {
      const current = await loadOrganizationWebhookEndpoint(tx, input, { forUpdate: true })
      const now = new Date()
      const [rotated] = await tx
        .update(organizationWebhookEndpoint)
        .set({
          encryptedSecret: encrypted,
          previousEncryptedSecret: input.expirePreviousNow ? null : current.encryptedSecret,
          previousSecretExpiresAt: input.expirePreviousNow
            ? null
            : new Date(now.getTime() + PREVIOUS_SECRET_TTL_MS),
          secretRotatedAt: now,
          updatedAt: now,
        })
        .where(eq(organizationWebhookEndpoint.id, current.id))
        .returning()
      await recordOrganizationWebhookAuditTx(
        tx,
        organizationWebhookOperations.rotateSecret,
        { organizationId: input.organizationId, principal, request },
        {
          action: AuditAction.ORGANIZATION_WEBHOOK_SECRET_ROTATED,
          resourceId: rotated.id,
          resourceName: auditableUrl(rotated.url),
          description: 'Rotated an organization webhook signing secret',
          metadata: { expirePreviousNow: Boolean(input.expirePreviousNow) },
        }
      )
      return rotated
    })
    return { ...presentEndpoint(row), secret }
  },
})
