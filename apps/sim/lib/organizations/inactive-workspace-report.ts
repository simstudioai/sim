import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { and, asc, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderInactiveWorkspacesEmail } from '@/components/emails'
import { ORGANIZATION_WORKSPACE_KIND_LABELS } from '@/lib/api/contracts/organization-workspaces'
import { isAccountBlocked } from '@/lib/auth/ban'
import {
  continueOutboxHandler,
  type DeferredOutboxHandlerResult,
  enqueueOutboxEvents,
  type OutboxEventContext,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import { INACTIVE_WORKSPACE_REPORT_EVENT } from '@/lib/organizations/inactive-workspace-report-event'
import { listOrganizationWorkspaceRecords } from '@/lib/organizations/queries'
import {
  countInactiveOrganizationWorkspaces,
  withWorkspaceActivity,
} from '@/lib/workspaces/inactivity'

const logger = createLogger('InactiveWorkspaceReport')

/** Organizations claimed per transaction; the cron keeps claiming until none are due. */
const CLAIM_BATCH_SIZE = 100

/** Owners and admins emailed per outbox run; a larger organization continues in the next run. */
const RECIPIENT_PAGE_SIZE = 50

/** Inactive workspaces the email lists; the rest are on the Workspaces page it links to. */
export const INACTIVE_WORKSPACE_REPORT_LIMIT = 25

interface InactiveWorkspaceReportPayload {
  organizationId: string
  /** The last owner or admin emailed by an earlier run of this report. */
  afterMemberId?: string
}

/**
 * Claims this month's report for every organization that has it on and has not had it this
 * calendar month (UTC), and queues one email job for each, in the same transaction as the claim.
 * Running it again in the same month claims nothing, so each organization gets one report a month
 * however often the cron fires. Returns how many organizations were claimed.
 */
export async function claimInactiveWorkspaceReports(now: Date = new Date()): Promise<number> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  let claimed = 0
  for (;;) {
    const batch = await db.transaction(async (tx) => {
      const due = await tx
        .select({ id: organization.id })
        .from(organization)
        .where(
          and(
            eq(organization.inactiveWorkspaceReportEnabled, true),
            or(
              isNull(organization.inactiveWorkspaceReportSentAt),
              lt(organization.inactiveWorkspaceReportSentAt, monthStart)
            )
          )
        )
        .orderBy(asc(organization.id))
        .limit(CLAIM_BATCH_SIZE)
        .for('update', { skipLocked: true })
      if (due.length === 0) return 0
      const ids = due.map((row) => row.id)
      await tx
        .update(organization)
        .set({ inactiveWorkspaceReportSentAt: now })
        .where(inArray(organization.id, ids))
      await enqueueOutboxEvents<InactiveWorkspaceReportPayload>(
        tx,
        INACTIVE_WORKSPACE_REPORT_EVENT,
        ids.map((organizationId) => ({ organizationId }))
      )
      return ids.length
    })
    claimed += batch
    if (batch < CLAIM_BATCH_SIZE) return claimed
  }
}

/**
 * Emails the organization's owners and admins the workspaces nobody has visited or run anything in
 * for 90 days, the first {@link INACTIVE_WORKSPACE_REPORT_LIMIT} by name and a link to the rest.
 * Sends nothing when the report was turned off after it was queued or no workspace is inactive.
 * Pages through the recipients in member order, checkpointing after each one, so every owner and
 * admin is covered once however many there are. A failed send is retried with the outbox's backoff
 * from that recipient on, each recipient with the event's full attempt budget; one that fails
 * every attempt is logged and skipped, so it never holds up the rest.
 */
async function sendInactiveWorkspaceReport(
  { organizationId, afterMemberId }: InactiveWorkspaceReportPayload,
  context: OutboxEventContext
): Promise<DeferredOutboxHandlerResult | undefined> {
  const [org] = await db
    .select({ name: organization.name, enabled: organization.inactiveWorkspaceReportEnabled })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!org?.enabled) return
  if (!hasEmailService()) {
    logger.info('Inactive workspace report skipped because email is not configured', {
      organizationId,
    })
    return
  }

  const recipients = await db
    .select({
      memberId: member.id,
      email: user.email,
      suspendedAt: user.suspendedAt,
      banned: user.banned,
      banExpires: user.banExpires,
    })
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
    .limit(RECIPIENT_PAGE_SIZE)
  if (recipients.length === 0) return

  const [page, total] = await Promise.all([
    listOrganizationWorkspaceRecords(organizationId, {
      activity: 'inactive',
      sortBy: 'name',
      sortOrder: 'asc',
      limit: INACTIVE_WORKSPACE_REPORT_LIMIT,
    }),
    countInactiveOrganizationWorkspaces(organizationId),
  ])
  if (page.data.length === 0) return
  const workspaces = await withWorkspaceActivity(page.data)

  const html = await renderInactiveWorkspacesEmail({
    organizationName: org.name,
    total,
    workspaces: workspaces.map(({ name, kind, activity }) => ({
      name,
      kindLabel: ORGANIZATION_WORKSPACE_KIND_LABELS[kind],
      ownerName: activity?.owner?.name ?? null,
      lastVisit: activity?.lastVisitAt ? formatDate(activity.lastVisitAt) : null,
      lastRun: activity?.lastRunAt ? formatDate(activity.lastRunAt) : null,
    })),
    reviewLink: `${getBaseUrl()}/o/${organizationId}/settings/workspaces?group=inactive`,
  })
  const subject = getEmailSubject('inactive-workspaces')
  for (const recipient of recipients) {
    context.signal.throwIfAborted()
    if (!isAccountBlocked(recipient)) {
      const failure = await sendReport({ to: recipient.email, subject, html })
      if (failure) {
        // Not checkpointed, so the retry resumes at this recipient and no one before it.
        if (context.attempts + 1 < context.maxAttempts) throw failure
        logger.error('Gave up on an inactive workspace report recipient', {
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
        ...continueOutboxHandler('Continue the inactive workspace report after a retried send'),
        resetAttempts: true,
      }
    }
  }
  if (recipients.length === RECIPIENT_PAGE_SIZE) {
    return continueOutboxHandler('Continue the inactive workspace report')
  }
}

/** Sends one copy of the report, returning why it failed, or null once it is sent or skipped. */
async function sendReport(options: { to: string; subject: string; html: string }) {
  try {
    const result = await sendEmail({ ...options, emailType: 'notifications' })
    return result.success ? null : new Error(result.message)
  } catch (error) {
    return toError(error)
  }
}

const payloadSchema = z.object({
  organizationId: z.string().min(1),
  afterMemberId: z.string().min(1).optional(),
})

export const inactiveWorkspaceReportOutboxHandlers = {
  [INACTIVE_WORKSPACE_REPORT_EVENT]: (rawPayload, context) =>
    sendInactiveWorkspaceReport(payloadSchema.parse(rawPayload), context),
} satisfies OutboxHandlerRegistry
