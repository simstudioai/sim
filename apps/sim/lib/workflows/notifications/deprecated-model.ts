import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { getEmailSubject, renderDeprecatedModelEmail } from '@/components/emails'
import { acquireLock, extendLock, releaseLock } from '@/lib/core/config/redis'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { resolveOwnerAndAdminRecipients } from '@/lib/workflows/notifications/recipients'

const logger = createLogger('DeprecatedModelNotifications')

const MAX_DEPRECATED_MODEL_RECIPIENTS = 10

/** A workflow that keeps running a retired model is re-notified at most this often. */
const NOTICE_INTERVAL_SECONDS = 30 * 24 * 60 * 60

/** Holds the notice while it is sent, so concurrent runs don't send it twice. */
const SENDING_CLAIM_SECONDS = 10 * 60

const CLAIM_VALUE = '1'

function noticeKey(workflowId: string, model: string): string {
  return `deprecated-model-notice:v1:${workflowId}:${model.toLowerCase()}`
}

/**
 * Emails a workflow's owner and its workspace admins that the workflow calls a
 * model its provider has retired, at most once per workflow and model per
 * {@link NOTICE_INTERVAL_SECONDS}. The claim is short while sending and only
 * extended once an email is delivered, so a failed attempt retries on a later run.
 *
 * Best-effort by contract: this never throws, because the model call that
 * triggered it must proceed exactly as it would without the notice.
 */
export async function notifyDeprecatedModelUsed(params: {
  workflowId: string
  model: string
}): Promise<void> {
  const { workflowId, model } = params
  const key = noticeKey(workflowId, model)

  try {
    const claimed = await acquireLock(key, CLAIM_VALUE, SENDING_CLAIM_SECONDS)
    if (!claimed) return
  } catch (error) {
    logger.error('Failed to claim deprecated-model notice', error, { workflowId, model })
    return
  }

  let delivered = 0
  try {
    delivered = await sendNotice(workflowId, model)
  } catch (error) {
    logger.error('Failed to notify deprecated model use', error, { workflowId, model })
  }

  try {
    if (delivered > 0) {
      await extendLock(key, CLAIM_VALUE, NOTICE_INTERVAL_SECONDS)
    } else {
      await releaseLock(key, CLAIM_VALUE)
    }
  } catch (error) {
    logger.error('Failed to settle deprecated-model notice claim', error, { workflowId, model })
  }
}

/** Sends the notice to every recipient and returns how many deliveries succeeded. */
async function sendNotice(workflowId: string, model: string): Promise<number> {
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
  if (!row) return 0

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
    return 0
  }

  const workflowLink = row.workspaceId
    ? `${getBaseUrl()}/workspace/${row.workspaceId}/w/${workflowId}`
    : undefined
  const subject = getEmailSubject('deprecated-model')

  let delivered = 0
  for (const recipient of recipients) {
    try {
      const html = await renderDeprecatedModelEmail({
        recipientName: recipient.name ?? undefined,
        workflowName: row.name,
        model,
        workflowLink,
      })
      const result = await sendEmail({
        to: recipient.email,
        subject,
        html,
        emailType: 'notifications',
      })
      if (result.success) delivered++
      else logger.warn('Deprecated-model email was not delivered', { workflowId, model })
    } catch (error) {
      logger.error('Failed to send deprecated-model email', error, { workflowId, model })
    }
  }

  logger.info('Sent deprecated-model notification', {
    workflowId,
    model,
    recipientCount: recipients.length,
    delivered,
  })
  return delivered
}
