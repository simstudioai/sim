import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { getEmailSubject, renderDeprecatedModelEmail } from '@/components/emails'
import { acquireLock } from '@/lib/core/config/redis'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { resolveOwnerAndAdminRecipients } from '@/lib/workflows/notifications/recipients'

const logger = createLogger('DeprecatedModelNotifications')

const MAX_DEPRECATED_MODEL_RECIPIENTS = 10

/** A workflow that keeps running a retired model is re-notified at most this often. */
const NOTICE_INTERVAL_SECONDS = 30 * 24 * 60 * 60

function noticeKey(workflowId: string, model: string): string {
  return `deprecated-model-notice:v1:${workflowId}:${model.toLowerCase()}`
}

/**
 * Emails a workflow's owner and its workspace admins that the workflow calls a
 * model its provider has retired, at most once per workflow and model per
 * {@link NOTICE_INTERVAL_SECONDS}.
 *
 * Best-effort by contract: this never throws, because the model call that
 * triggered it must proceed exactly as it would without the notice.
 */
export async function notifyDeprecatedModelUsed(params: {
  workflowId: string
  model: string
}): Promise<void> {
  const { workflowId, model } = params

  try {
    const claimed = await acquireLock(noticeKey(workflowId, model), '1', NOTICE_INTERVAL_SECONDS)
    if (!claimed) return

    const rows = await db
      .select({
        name: workflow.name,
        userId: workflow.userId,
        workspaceId: workflow.workspaceId,
      })
      .from(workflow)
      .where(eq(workflow.id, workflowId))
      .limit(1)

    const row = rows[0]
    if (!row) return

    const recipients = await resolveOwnerAndAdminRecipients(
      row.userId,
      row.workspaceId,
      MAX_DEPRECATED_MODEL_RECIPIENTS
    )
    if (recipients.length === 0) {
      logger.warn('Deprecated model in use but no recipients could be resolved', {
        workflowId,
        model,
      })
      return
    }

    const workflowLink = row.workspaceId
      ? `${getBaseUrl()}/workspace/${row.workspaceId}/w/${workflowId}`
      : undefined
    const subject = getEmailSubject('deprecated-model')

    for (const recipient of recipients) {
      try {
        const html = await renderDeprecatedModelEmail({
          recipientName: recipient.name ?? undefined,
          workflowName: row.name,
          model,
          workflowLink,
        })
        await sendEmail({ to: recipient.email, subject, html, emailType: 'notifications' })
      } catch (error) {
        logger.error('Failed to send deprecated-model email', error, { workflowId, model })
      }
    }

    logger.info('Sent deprecated-model notification', {
      workflowId,
      model,
      recipientCount: recipients.length,
    })
  } catch (error) {
    logger.error('Failed to notify deprecated model use', error, { workflowId, model })
  }
}
