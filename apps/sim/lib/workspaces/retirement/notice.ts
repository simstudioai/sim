import { outboxEvent } from '@sim/db/schema'
import { and, eq, gt, sql } from 'drizzle-orm'
import { enqueueOutboxEvent, patchOutboxEventPayload } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks/emit'
import { RETIRED_WORKSPACE_NOTICE_EVENT } from '@/lib/workspaces/retirement/notice-event'
import { retiredWorkspaceDeletesAt } from '@/lib/workspaces/retirement/state'

/**
 * How long a notice waits for more retirements before it is sent, so removing many members at
 * once (a directory deprovisioning a team) sends each admin one email rather than one per member.
 */
export const RETIRED_WORKSPACE_NOTICE_DELAY_MS = 10 * 60 * 1000

/** Workspaces one notice lists; a retirement past this starts the next notice. */
const RETIRED_WORKSPACE_NOTICE_LIMIT = 50

export interface RetiredWorkspaceNoticePayload {
  organizationId: string
  workspaceIds: string[]
  /** The last owner or admin emailed by an earlier run of this notice. */
  afterMemberId?: string
}

/**
 * Announces member workspaces that were just retired, in the transaction that retires them: a
 * `workspace.retired` webhook event for each, and the email to the organization's owners and
 * admins. Retirements within {@link RETIRED_WORKSPACE_NOTICE_DELAY_MS} of the first share one
 * email, as long as it lists fewer than {@link RETIRED_WORKSPACE_NOTICE_LIMIT}. The window is
 * measured from when the notice was queued, so one the worker is late to or is retrying takes no
 * more.
 */
export async function announceRetiredWorkspacesTx(
  tx: DbTransaction,
  {
    organizationId,
    memberUserId,
    retiredAt,
    workspaceIds: ids,
  }: {
    organizationId: string
    memberUserId: string
    retiredAt: Date
    workspaceIds: string[]
  }
): Promise<void> {
  if (ids.length === 0) return
  const deletesAt = retiredWorkspaceDeletesAt(retiredAt).toISOString()
  for (const workspaceId of ids) {
    await emitOrganizationWebhookEventTx(tx, {
      organizationId,
      type: 'workspace.retired',
      data: {
        workspaceId,
        memberUserId,
        deletesAt,
      },
    })
  }

  /**
   * Row-locked, so a notice is never extended once the worker claims it. One locked already is
   * skipped and a second notice queued: a removal never waits on another for its email.
   */
  const [pending] = await tx
    .select({ id: outboxEvent.id, payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, RETIRED_WORKSPACE_NOTICE_EVENT),
        eq(outboxEvent.status, 'pending'),
        eq(outboxEvent.attempts, 0),
        gt(
          outboxEvent.createdAt,
          sql`now() - ${RETIRED_WORKSPACE_NOTICE_DELAY_MS}::int * interval '1 millisecond'`
        ),
        sql`${outboxEvent.payload} ->> 'organizationId' = ${organizationId}`,
        sql`${outboxEvent.payload} ->> 'afterMemberId' IS NULL`,
        sql`json_array_length(${outboxEvent.payload} -> 'workspaceIds') + ${ids.length}::int <= ${RETIRED_WORKSPACE_NOTICE_LIMIT}::int`
      )
    )
    .for('update', { skipLocked: true })
    .limit(1)
  if (pending) {
    const listed = (pending.payload as RetiredWorkspaceNoticePayload).workspaceIds
    await patchOutboxEventPayload(tx, pending.id, {
      workspaceIds: [...listed, ...ids.filter((id) => !listed.includes(id))],
    })
    return
  }
  await enqueueOutboxEvent<RetiredWorkspaceNoticePayload>(
    tx,
    RETIRED_WORKSPACE_NOTICE_EVENT,
    { organizationId, workspaceIds: ids },
    { availableAt: new Date(Date.now() + RETIRED_WORKSPACE_NOTICE_DELAY_MS) }
  )
}
