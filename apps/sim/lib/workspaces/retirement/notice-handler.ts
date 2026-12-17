import { db } from '@sim/db'
import { member, organization, user, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { and, asc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderRetiredWorkspacesEmail } from '@/components/emails'
import { getActivelyBannedUserIds } from '@/lib/auth/ban'
import {
  continueOutboxHandler,
  type DeferredOutboxHandlerResult,
  type OutboxEventContext,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import type { RetiredWorkspaceNoticePayload } from '@/lib/workspaces/retirement/notice'
import { RETIRED_WORKSPACE_NOTICE_EVENT } from '@/lib/workspaces/retirement/notice-event'
import { retiredWorkspaceDeletesAt } from '@/lib/workspaces/retirement/state'

const logger = createLogger('RetiredWorkspaceNotice')

/** Owners and admins emailed per outbox run; a larger organization continues in the next run. */
const RECIPIENT_PAGE_SIZE = 50

/** The Workspaces settings link for one retired workspace's report, or the whole Retired group. */
function workspacesLink(organizationId: string, reportWorkspaceId?: string): string {
  const query = new URLSearchParams({ group: 'retired' })
  if (reportWorkspaceId) query.set('report', reportWorkspaceId)
  return `${getBaseUrl()}/o/${organizationId}/settings/workspaces?${query}`
}

/**
 * Emails the organization's owners and admins the member workspaces retired since the notice was
 * queued, each linked to its report. A workspace restored or deleted since then is left out, and
 * nothing is sent when none is left. Recipients are paged in member order with a checkpoint after
 * each, as the inactive workspace report does, and blocked accounts are skipped. A failed send is
 * retried from that recipient with a fresh attempt budget; one that fails every attempt is logged
 * and skipped.
 */
async function sendRetiredWorkspaceNotice(
  { organizationId, workspaceIds, afterMemberId }: RetiredWorkspaceNoticePayload,
  context: OutboxEventContext
): Promise<DeferredOutboxHandlerResult | undefined> {
  if (!hasEmailService()) {
    logger.info('Retired workspace notice skipped because email is not configured', {
      organizationId,
    })
    return
  }
  const [[org], retired, recipients] = await Promise.all([
    db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1),
    db
      .select({
        id: workspace.id,
        name: workspace.name,
        retiredAt: workspace.retiredAt,
        memberName: user.name,
      })
      .from(workspace)
      .leftJoin(user, eq(user.id, workspace.memberUserId))
      .where(
        and(
          inArray(workspace.id, workspaceIds),
          eq(workspace.organizationId, organizationId),
          isNotNull(workspace.retiredAt),
          isNull(workspace.archivedAt)
        )
      )
      .orderBy(asc(workspace.name), asc(workspace.id)),
    db
      .select({ memberId: member.id, userId: user.id, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(member.organizationId, organizationId),
          inArray(member.role, ['owner', 'admin']),
          afterMemberId ? gt(member.id, afterMemberId) : undefined
        )
      )
      .orderBy(asc(member.id))
      .limit(RECIPIENT_PAGE_SIZE),
  ])
  if (!org || retired.length === 0 || recipients.length === 0) return
  /** Throws on a failed read, so the page is retried rather than sent to a blocked account. */
  const blocked = new Set(await getActivelyBannedUserIds(recipients.map((row) => row.userId)))

  const html = await renderRetiredWorkspacesEmail({
    organizationName: org.name,
    workspaces: retired.flatMap(({ id, name, memberName, retiredAt }) =>
      retiredAt
        ? [
            {
              name,
              memberName,
              deletesOn: formatDate(retiredWorkspaceDeletesAt(retiredAt)),
              reportLink: workspacesLink(organizationId, id),
            },
          ]
        : []
    ),
    reviewLink: workspacesLink(organizationId),
  })
  const subject = getEmailSubject('retired-workspaces')
  for (const recipient of recipients) {
    context.signal.throwIfAborted()
    if (!blocked.has(recipient.userId)) {
      const failure = await sendNotice({ to: recipient.email, subject, html })
      if (failure) {
        // Not checkpointed, so the retry resumes at this recipient and no one before it.
        if (context.attempts + 1 < context.maxAttempts) throw failure
        logger.error('Gave up on a retired workspace notice recipient', {
          organizationId,
          memberId: recipient.memberId,
          attempts: context.attempts + 1,
          error: failure,
        })
      }
    }
    // After each recipient, so a retry resends to no one already reached.
    await context.checkpointPayload({ afterMemberId: recipient.memberId })
    // Attempts spent so far were this recipient's; the next one starts with a full budget.
    if (context.attempts > 0) {
      return {
        ...continueOutboxHandler('Continue the retired workspace notice after a retried send'),
        resetAttempts: true,
      }
    }
  }
  if (recipients.length === RECIPIENT_PAGE_SIZE) {
    return continueOutboxHandler('Continue the retired workspace notice')
  }
}

/** Sends one copy of the notice, returning why it failed, or null once it is sent. */
async function sendNotice(options: { to: string; subject: string; html: string }) {
  try {
    const result = await sendEmail({ ...options, emailType: 'notifications' })
    return result.success ? null : new Error(result.message)
  } catch (error) {
    return toError(error)
  }
}

const payloadSchema = z.object({
  organizationId: z.string().min(1),
  workspaceIds: z.array(z.string().min(1)).min(1),
  afterMemberId: z.string().min(1).optional(),
})

export const retiredWorkspaceNoticeOutboxHandlers = {
  [RETIRED_WORKSPACE_NOTICE_EVENT]: (rawPayload, context) =>
    sendRetiredWorkspaceNotice(payloadSchema.parse(rawPayload), context),
} satisfies OutboxHandlerRegistry
