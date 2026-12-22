import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { workflow, workflowSchedule } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { getEmailSubject, renderScheduleDisabledEmail } from '@/components/emails'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { resolveOwnerAndAdminRecipients } from '@/lib/workflows/notifications/recipients'
import type { ScheduleDisableReason } from '@/lib/workflows/schedules/disable-reasons'
import { emitScheduleDisabledEvent } from '@/lib/workspace-events/emitter'

const logger = createLogger('ScheduleDisableNotifications')

/**
 * Fan-out cap so one tick over a large workspace can't turn into hundreds of
 * inline sends. The schedule's creator is always kept.
 */
const MAX_SCHEDULE_DISABLE_RECIPIENTS = 20

/**
 * The row's values as the disabling write left them, taken from that write's
 * `RETURNING`. A later read could see a schedule a person has since turned back
 * on, with its failure count reset and a newer `updatedAt`.
 */
export interface ScheduleDisableSnapshot {
  failedCount: number
  disabledAt: Date
}

/**
 * Tells people after Sim turns a schedule off on its own: records it in the audit log, raises the
 * `schedule_disabled` workspace event for a workflow schedule (a scheduled job
 * has no workflow to watch), then emails the schedule's creator and the
 * workspace admins. Callers invoke it once per `active -> disabled` transition.
 *
 * Pass `snapshot` from the disabling write whenever it is at hand: the event and
 * email then report the disable itself. Without one (the job paths, whose
 * disable writes return no counts) both fall back to reading the row now.
 *
 * `email: false` raises the event without emailing, for a caller that caps how
 * many emails one batch may send but must still raise every schedule's event.
 *
 * Best-effort by contract: this never throws, because a mail failure must not
 * fault the schedule tick that called it.
 */
export async function notifyScheduleAutoDisabled(params: {
  scheduleId: string
  reason: ScheduleDisableReason
  requestId?: string
  snapshot?: ScheduleDisableSnapshot
  email?: boolean
}): Promise<void> {
  const { scheduleId, reason, requestId, snapshot, email = true } = params

  try {
    const rows = await db
      .select({
        failedCount: workflowSchedule.failedCount,
        disabledAt: workflowSchedule.updatedAt,
        workflowId: workflowSchedule.workflowId,
        workflowName: workflow.name,
        workflowUserId: workflow.userId,
        workflowWorkspaceId: workflow.workspaceId,
        jobTitle: workflowSchedule.jobTitle,
        jobUserId: workflowSchedule.sourceUserId,
        jobWorkspaceId: workflowSchedule.sourceWorkspaceId,
      })
      .from(workflowSchedule)
      .leftJoin(workflow, eq(workflow.id, workflowSchedule.workflowId))
      .where(eq(workflowSchedule.id, scheduleId))
      .limit(1)

    const row = rows[0]
    if (!row) {
      logger.warn('Schedule auto-disabled but the row could not be read', { scheduleId, reason })
      return
    }

    const failedCount = snapshot?.failedCount ?? row.failedCount
    const disabledAt = snapshot?.disabledAt ?? row.disabledAt

    /** A scheduled job has no workflow; its owner, workspace and title live on the schedule. */
    const ownerUserId = row.workflowUserId ?? row.jobUserId
    const workspaceId = row.workflowWorkspaceId ?? row.jobWorkspaceId
    const resourceName = row.workflowName ?? row.jobTitle ?? undefined

    recordAudit({
      workspaceId,
      actorId: null,
      actorName: 'System',
      action: AuditAction.SCHEDULE_UPDATED,
      resourceType: AuditResourceType.SCHEDULE,
      resourceId: scheduleId,
      resourceName,
      description: `Sim turned off the schedule of "${resourceName ?? scheduleId}"`,
      metadata: { workflowId: row.workflowId, enabled: false, reason, failedCount },
    })

    const [, recipients] = await Promise.all([
      row.workflowId && row.workflowName && row.workflowWorkspaceId
        ? emitScheduleDisabledEvent({
            workflowId: row.workflowId,
            workflowName: row.workflowName,
            workspaceId: row.workflowWorkspaceId,
            scheduleId,
            disabledReason: reason,
            failedCount,
            disabledAt,
          })
        : undefined,
      email
        ? resolveOwnerAndAdminRecipients(ownerUserId, workspaceId, MAX_SCHEDULE_DISABLE_RECIPIENTS)
        : undefined,
    ])
    if (!recipients) return
    if (recipients.length === 0) {
      logger.warn('Schedule auto-disabled but no recipients could be resolved', {
        scheduleId,
        reason,
        workspaceId,
      })
      return
    }

    const manageLink = buildManageLink(workspaceId, row.workflowId)
    const subject = getEmailSubject('schedule-disabled')

    for (const recipient of recipients) {
      try {
        const html = await renderScheduleDisabledEmail({
          recipientName: recipient.name ?? undefined,
          resourceName,
          reason,
          failedCount,
          manageLink,
        })

        await sendEmail({
          to: recipient.email,
          subject,
          html,
          emailType: 'notifications',
        })
      } catch (error) {
        logger.error('Failed to send schedule-disabled email', error, {
          scheduleId,
          requestId,
        })
      }
    }

    logger.info('Sent schedule-disabled notification', {
      scheduleId,
      reason,
      recipientCount: recipients.length,
      requestId,
    })
  } catch (error) {
    logger.error('Failed to notify schedule auto-disable', error, { scheduleId, reason, requestId })
  }
}

function buildManageLink(
  workspaceId: string | null,
  workflowId: string | null
): string | undefined {
  if (!workspaceId || !workflowId) return undefined
  return `${getBaseUrl()}/workspace/${workspaceId}/w/${workflowId}`
}
