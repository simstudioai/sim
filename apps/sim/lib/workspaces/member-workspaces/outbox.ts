import { db } from '@sim/db'
import { member, organization } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq, gt } from 'drizzle-orm'
import { z } from 'zod'
import {
  continueOutboxHandler,
  enqueueOutboxEvent,
  type OutboxHandler,
  OutboxPermanentError,
} from '@/lib/core/outbox/service'
import {
  MEMBER_WORKSPACE_BACKFILL_EVENT,
  MEMBER_WORKSPACE_ENSURE_EVENT,
} from '@/lib/workspaces/member-workspaces/events'
import { ensureMemberWorkspace } from '@/lib/workspaces/member-workspaces/provision'

const logger = createLogger('MemberWorkspacesOutbox')

/** Members handled per run; each creation is its own short transaction. */
const BACKFILL_BATCH_SIZE = 25

const ensurePayloadSchema = z.object({
  organizationId: z.string().min(1),
  userId: z.string().min(1),
})

const backfillPayloadSchema = z.object({
  organizationId: z.string().min(1),
  /** Members are walked in `userId` order; the last one a finished run handled. */
  afterUserId: z.string().min(1).optional(),
})

const ensureMemberWorkspaceHandler: OutboxHandler<unknown> = async (rawPayload) => {
  const parsed = ensurePayloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new OutboxPermanentError('Invalid member workspace payload')
  await ensureMemberWorkspace(parsed.data)
}

const backfillMemberWorkspacesHandler: OutboxHandler<unknown> = async (rawPayload, context) => {
  const parsed = backfillPayloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new OutboxPermanentError('Invalid member workspace backfill payload')
  const { organizationId, afterUserId } = parsed.data

  const [settings] = await db
    .select({ enabled: organization.memberWorkspacesEnabled })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!settings?.enabled) return

  const rows = await db
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, organizationId),
        afterUserId ? gt(member.userId, afterUserId) : undefined
      )
    )
    .orderBy(member.userId)
    .limit(BACKFILL_BATCH_SIZE + 1)

  const batch = rows.slice(0, BACKFILL_BATCH_SIZE)
  let lastHandledUserId: string | undefined
  let created = 0
  for (const { userId } of batch) {
    if (context.signal.aborted) break
    try {
      if ((await ensureMemberWorkspace({ organizationId, userId })) === 'created') created++
    } catch (error) {
      /** One member's failure retries on its own event instead of holding up everyone after them. */
      logger.warn('Member workspace backfill deferred a member to its own retry', {
        organizationId,
        userId,
        error: getErrorMessage(error),
      })
      await enqueueOutboxEvent(db, MEMBER_WORKSPACE_ENSURE_EVENT, { organizationId, userId })
    }
    lastHandledUserId = userId
  }
  logger.info('Member workspace backfill batch done', { organizationId, created })
  /** The lease is gone, so progress cannot be saved; a rerun finds this batch's workspaces made. */
  if (context.signal.aborted) return continueOutboxHandler('Member workspace backfill timed out')

  const finished = rows.length <= BACKFILL_BATCH_SIZE && lastHandledUserId === batch.at(-1)?.userId
  if (finished) return
  if (!lastHandledUserId) throw new Error('Member workspace backfill made no progress')
  await context.checkpointPayload({ afterUserId: lastHandledUserId })
  return continueOutboxHandler('Continuing member workspace backfill')
}

export const memberWorkspaceOutboxHandlers = {
  [MEMBER_WORKSPACE_ENSURE_EVENT]: ensureMemberWorkspaceHandler,
  [MEMBER_WORKSPACE_BACKFILL_EVENT]: backfillMemberWorkspacesHandler,
} as const
