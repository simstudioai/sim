import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { webhook, workflow } from '@sim/db/schema'
import { openStoredJsonForShape } from '@sim/db/sealed-json'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { omit } from '@sim/utils/object'
import { and, eq, isNotNull } from 'drizzle-orm'
import { z } from 'zod'
import type { OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import { generateRequestId } from '@/lib/core/utils/request'
import { cleanupExternalWebhook } from '@/lib/webhooks/provider-subscriptions'
import {
  MOVED_WEBHOOK_CLEANUP_EVENT,
  type MovedWebhookSnapshot,
} from '@/lib/workspaces/retirement/move/webhook-cleanup-event'

const logger = createLogger('MovedWebhookCleanup')

/** Failed attempts a row gets before the move gives up on unsubscribing it. */
const MAX_ROW_FAILURES = 5

const payloadSchema = z
  .object({
    workflowId: z.string().min(1),
    workspaceId: z.string().min(1),
    ownerUserId: z.string().min(1),
    webhookIds: z.array(z.string().min(1)),
    webhooks: z.array(
      z
        .object({
          id: z.string().min(1),
          provider: z.string().nullable(),
          path: z.string().nullable(),
          routingKey: z.string().nullable(),
          blockId: z.string().nullable(),
          storedProviderConfig: z.string().nullable(),
        })
        .strict()
    ),
    /** The rows done with: unsubscribed and deleted, or given up on. */
    settled: z.array(z.string()).default([]),
    /** Failed attempts so far, by webhook id. */
    failures: z.record(z.string(), z.number().int().nonnegative()).default({}),
  })
  .strict()

/**
 * Unsubscribes each webhook a moved workflow left behind at its provider, as the workspace and
 * owner that made the subscription, then deletes its row. A row that keeps failing is given up
 * on: it stays archived (and owned by the move), its failure is counted on it, and the attempt is
 * logged and audited in
 * the old workspace, since the subscription may live on at the provider. That is the outcome when
 * the subscription rests on an account of the departed member, who can no longer use it.
 */
export const movedWebhookCleanupOutboxHandlers = {
  [MOVED_WEBHOOK_CLEANUP_EVENT]: async (rawPayload, context) => {
    const payload = payloadSchema.parse(rawPayload)
    const requestId = generateRequestId()
    const [current] = await db.select().from(workflow).where(eq(workflow.id, payload.workflowId))
    /** The context the subscriptions were made in, whatever the workflow's is now. */
    const madeIn: Record<string, unknown> = {
      ...(current ?? { id: payload.workflowId }),
      workspaceId: payload.workspaceId,
      userId: payload.ownerUserId,
    }
    const settled = new Set(payload.settled)
    const failures = { ...payload.failures }
    for (const snapshot of payload.webhooks) {
      if (settled.has(snapshot.id)) continue
      context.signal.throwIfAborted()
      const [stored] = await db
        .select()
        .from(webhook)
        .where(
          and(
            eq(webhook.id, snapshot.id),
            eq(webhook.workflowId, payload.workflowId),
            isNotNull(webhook.archivedAt)
          )
        )
      /** A workflow deleted for good took its rows; the subscription is still the provider's. */
      const row = stored ?? fromSnapshot(snapshot, payload.workflowId)
      try {
        await cleanupExternalWebhook(row, madeIn, requestId, { throwOnError: true })
        if (stored) await db.delete(webhook).where(eq(webhook.id, snapshot.id))
        settled.add(snapshot.id)
      } catch (error) {
        const attempts = (failures[snapshot.id] ?? 0) + 1
        failures[snapshot.id] = attempts
        if (attempts < MAX_ROW_FAILURES) continue
        await giveUp(snapshot, payload, toError(error).message, stored !== undefined)
        settled.add(snapshot.id)
      }
    }
    await context.checkpointPayload({ settled: [...settled], failures })
    const remaining = payload.webhooks.length - settled.size
    if (remaining > 0) {
      throw new Error(`${remaining} moved webhook(s) could not be unsubscribed yet`)
    }
  },
} satisfies OutboxHandlerRegistry

/** The webhook as the move found it, its provider config opened as its column would read it. */
function fromSnapshot(snapshot: MovedWebhookSnapshot, workflowId: string) {
  return {
    ...omit(snapshot, ['storedProviderConfig']),
    workflowId,
    providerConfig:
      snapshot.storedProviderConfig === null
        ? {}
        : openStoredJsonForShape(JSON.parse(snapshot.storedProviderConfig), 'webhookConfig'),
  }
}

async function giveUp(
  row: MovedWebhookSnapshot,
  payload: z.output<typeof payloadSchema>,
  reason: string,
  stored: boolean
) {
  const now = new Date()
  if (stored) {
    await db
      .update(webhook)
      .set({ failedCount: MAX_ROW_FAILURES, lastFailedAt: now, updatedAt: now })
      .where(eq(webhook.id, row.id))
  }
  logger.error('Gave up unsubscribing a moved workflow’s webhook at its provider', {
    webhookId: row.id,
    workflowId: payload.workflowId,
    workspaceId: payload.workspaceId,
    provider: row.provider,
    error: reason,
  })
  recordAudit({
    workspaceId: payload.workspaceId,
    actorId: null,
    action: AuditAction.WEBHOOK_UPDATED,
    resourceType: AuditResourceType.WEBHOOK,
    resourceId: row.id,
    resourceName: row.provider ?? undefined,
    description: `Could not unsubscribe the ${row.provider ?? 'webhook'} subscription of a moved workflow; it may still be registered with the provider`,
    metadata: { workflowId: payload.workflowId, reason },
  })
}
