import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { formatDate } from '@sim/utils/formatting'
import { and, asc, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderInactiveWorkspacesEmail } from '@/components/emails'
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
  readWorkspaceActivity,
} from '@/lib/workspaces/inactivity'

const logger = createLogger('InactiveWorkspaceReport')

/** Organizations claimed per transaction; the cron keeps claiming until none are due. */
const CLAIM_BATCH_SIZE = 100

/** Owners and admins emailed per outbox run; a larger organization continues in the next run. */
const RECIPIENT_PAGE_SIZE = 50

/** Inactive workspaces the email lists; the rest are on the Workspaces page it links to. */
export const INACTIVE_WORKSPACE_REPORT_LIMIT = 25

const KIND_LABELS = { team: 'Team', managed: 'Managed', member: 'Member' } as const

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

function formatOptionalDate(date: Date | null): string | null {
  return date ? formatDate(date) : null
}

/**
 * Emails the organization's owners and admins the workspaces nobody has visited or run anything in
 * for 90 days, the first {@link INACTIVE_WORKSPACE_REPORT_LIMIT} by name and a link to the rest.
 * Sends nothing when the report was turned off after it was queued or no workspace is inactive.
 * Pages through the recipients in member order, checkpointing after each page, so every owner and
 * admin is covered once however many there are. One failed send does not stop the others.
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

  const { data: workspaces } = await listOrganizationWorkspaceRecords(organizationId, {
    activity: 'inactive',
    sortBy: 'name',
    sortOrder: 'asc',
    limit: INACTIVE_WORKSPACE_REPORT_LIMIT,
  })
  if (workspaces.length === 0) return
  const [total, activity] = await Promise.all([
    countInactiveOrganizationWorkspaces(organizationId),
    readWorkspaceActivity(workspaces.map((row) => row.id)),
  ])

  const html = await renderInactiveWorkspacesEmail({
    organizationName: org.name,
    total: Math.max(total, workspaces.length),
    workspaces: workspaces.map((row) => {
      const details = activity.get(row.id)
      return {
        name: row.name,
        kindLabel: KIND_LABELS[row.kind],
        ownerName: details?.owner?.name ?? null,
        lastVisit: formatOptionalDate(details?.lastVisitAt ?? null),
        lastRun: formatOptionalDate(details?.lastRunAt ?? null),
      }
    }),
    reviewLink: `${getBaseUrl()}/o/${organizationId}/settings/workspaces?group=inactive`,
  })
  const subject = getEmailSubject('inactive-workspaces')
  for (const recipient of recipients) {
    if (isAccountBlocked(recipient)) continue
    context.signal.throwIfAborted()
    try {
      const result = await sendEmail({
        to: recipient.email,
        subject,
        html,
        emailType: 'notifications',
      })
      if (!result.success) throw new Error(result.message)
    } catch (error) {
      logger.error('Failed to send inactive workspace report', { organizationId, error })
    }
  }
  await context.checkpointPayload({ afterMemberId: recipients[recipients.length - 1].memberId })
  if (recipients.length === RECIPIENT_PAGE_SIZE) {
    return continueOutboxHandler('Continue the inactive workspace report')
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
