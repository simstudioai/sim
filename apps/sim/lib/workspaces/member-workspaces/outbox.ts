import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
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
import {
  createMemberWorkspace,
  ensureMemberWorkspace,
  isMemberWorkspaceOrganizationEntitled,
  listMembersMissingMemberWorkspace,
} from '@/lib/workspaces/member-workspaces/provision'

const logger = createLogger('MemberWorkspacesOutbox')

/**
 * Members handled per run. Each creation is its own short transaction; a run stops early when its
 * execution window closes.
 */
const BACKFILL_BATCH_SIZE = 100
const DEADLINE_MARGIN_MS = 15_000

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

/**
 * Walks only members still missing their member workspace, so a rerun or a second turn-on reads
 * nobody who already has one, and finds nobody once the setting is off.
 */
const backfillMemberWorkspacesHandler: OutboxHandler<unknown> = async (rawPayload, context) => {
  const parsed = backfillPayloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new OutboxPermanentError('Invalid member workspace backfill payload')
  const { organizationId, afterUserId } = parsed.data

  if (!(await isMemberWorkspaceOrganizationEntitled(organizationId))) return
  const rows = await listMembersMissingMemberWorkspace(
    organizationId,
    afterUserId,
    BACKFILL_BATCH_SIZE + 1
  )
  const batch = rows.slice(0, BACKFILL_BATCH_SIZE)

  /** Stops with time to spare so the run saves its progress instead of being cut off as a failure. */
  const stopAt = (context.deadlineAt ?? Number.POSITIVE_INFINITY) - DEADLINE_MARGIN_MS
  let lastHandledUserId: string | undefined
  let created = 0
  for (const target of batch) {
    if (context.signal.aborted || Date.now() >= stopAt) break
    try {
      if ((await createMemberWorkspace(target)) === 'created') created++
    } catch (error) {
      /** One member's failure retries on its own event instead of holding up everyone after them. */
      logger.warn('Member workspace backfill deferred a member to its own retry', {
        organizationId,
        userId: target.userId,
        error: getErrorMessage(error),
      })
      await enqueueOutboxEvent(db, MEMBER_WORKSPACE_ENSURE_EVENT, {
        organizationId,
        userId: target.userId,
      })
    }
    lastHandledUserId = target.userId
  }
  logger.info('Member workspace backfill batch done', { organizationId, created })

  const walkedAll = rows.length <= BACKFILL_BATCH_SIZE && lastHandledUserId === batch.at(-1)?.userId
  if (walkedAll) return
  if (!lastHandledUserId)
    throw new Error('Member workspace backfill ran out of time before any member')
  await context.checkpointPayload({ afterUserId: lastHandledUserId })
  return continueOutboxHandler('Continuing member workspace backfill')
}

export const memberWorkspaceOutboxHandlers = {
  [MEMBER_WORKSPACE_ENSURE_EVENT]: ensureMemberWorkspaceHandler,
  [MEMBER_WORKSPACE_BACKFILL_EVENT]: backfillMemberWorkspacesHandler,
} as const
