import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateShortId } from '@sim/utils/id'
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

/**
 * Holds the notice while it is sent, so concurrent runs don't send it twice. Sized
 * well past the worst case of {@link MAX_DEPRECATED_MODEL_RECIPIENTS} sequential sends.
 */
const SENDING_CLAIM_SECONDS = 30 * 60

function noticeKey(workflowId: string, model: string): string {
  return `deprecated-model-notice:v1:${workflowId}:${model.toLowerCase()}`
}

/**
 * Emails a workflow's owner and its workspace admins that the workflow calls a
 * model its provider has retired, and which model it now runs on when the call
 * was moved to a successor, at most once per workflow and model per
 * {@link NOTICE_INTERVAL_SECONDS}. The claim is short while sending and only
 * extended once an email is delivered, so an attempt that reaches nobody retries on a
 * later run. The notice is per workflow, not per recipient: once anyone responsible
 * for the workflow has it, a recipient whose send failed is not retried.
 *
 * Best-effort by contract: this never throws, because the model call that
 * triggered it must proceed exactly as it would without the notice.
 */
export async function notifyDeprecatedModelUsed(params: {
  workflowId: string
  model: string
  /** The model the call ran on instead, or null when it still called the retired one. */
  successor: string | null
}): Promise<void> {
  const { workflowId, model, successor } = params
  const key = noticeKey(workflowId, model)
  const claimToken = generateShortId()

  try {
    const claimed = await acquireLock(key, claimToken, SENDING_CLAIM_SECONDS)
    if (!claimed) return
  } catch (error) {
    logger.error('Failed to claim deprecated-model notice', error, { workflowId, model })
    return
  }

  let delivered = 0
  try {
    delivered = await sendNotice(workflowId, model, successor)
  } catch (error) {
    logger.error('Failed to notify deprecated model use', error, { workflowId, model })
  }

  try {
    if (delivered === 0) {
      await releaseLock(key, claimToken)
    } else if (!(await extendLock(key, claimToken, NOTICE_INTERVAL_SECONDS))) {
      // The sending claim lapsed mid-send; re-claim unless another run already has.
      await acquireLock(key, claimToken, NOTICE_INTERVAL_SECONDS)
    }
  } catch (error) {
    logger.error('Failed to settle deprecated-model notice claim', error, { workflowId, model })
  }
}

/** Sends the notice to every recipient and returns how many deliveries succeeded. */
async function sendNotice(
  workflowId: string,
  model: string,
  successor: string | null
): Promise<number> {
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
        successor: successor ?? undefined,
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
