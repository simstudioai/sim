import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { webhook, workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { getEmailSubject, renderTriggerDisabledEmail } from '@/components/emails'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { sendEmail } from '@/lib/messaging/email/mailer'
import type { WebhookDisableReason } from '@/lib/webhooks/polling/disable-reasons'
import { resolveOwnerAndAdminRecipients } from '@/lib/workflows/notifications/recipients'

const logger = createLogger('WebhookDisableNotifications')

/**
 * Fan-out cap so one poll tick over a large workspace can't turn into hundreds of
 * inline sends. The workflow's owner is always kept.
 */
const MAX_TRIGGER_DISABLE_RECIPIENTS = 20

/**
 * Records in the audit log that Sim turned a polling trigger off on its own, then emails the
 * workflow's owner and the workspace admins. Callers invoke it once per `active -> disabled`
 * transition. Best-effort by contract: this never throws, because a mail failure
 * must not fault the poll that called it.
 */
export async function notifyWebhookAutoDisabled(params: {
  webhookId: string
  reason: WebhookDisableReason
  failedCount?: number
}): Promise<void> {
  const { webhookId, reason, failedCount } = params

  try {
    const [row] = await db
      .select({
        workflowId: workflow.id,
        workflowName: workflow.name,
        ownerUserId: workflow.userId,
        workspaceId: workflow.workspaceId,
        provider: webhook.provider,
      })
      .from(webhook)
      .innerJoin(workflow, eq(workflow.id, webhook.workflowId))
      .where(eq(webhook.id, webhookId))
      .limit(1)

    if (!row) {
      logger.warn('Webhook auto-disabled but its workflow could not be read', { webhookId, reason })
      return
    }

    recordAudit({
      workspaceId: row.workspaceId,
      actorId: null,
      actorName: 'System',
      action: AuditAction.WEBHOOK_UPDATED,
      resourceType: AuditResourceType.WEBHOOK,
      resourceId: webhookId,
      resourceName: row.provider ?? undefined,
      description: `Sim turned off a trigger of workflow "${row.workflowName}"`,
      metadata: {
        workflowId: row.workflowId,
        provider: row.provider,
        enabled: false,
        reason,
        ...(failedCount !== undefined ? { failedCount } : {}),
      },
    })

    const recipients = await resolveOwnerAndAdminRecipients(
      row.ownerUserId,
      row.workspaceId,
      MAX_TRIGGER_DISABLE_RECIPIENTS
    )
    if (recipients.length === 0) {
      logger.warn('Webhook auto-disabled but no recipients could be resolved', {
        webhookId,
        reason,
      })
      return
    }

    const manageLink = row.workspaceId
      ? `${getBaseUrl()}/workspace/${row.workspaceId}/w/${row.workflowId}`
      : undefined
    const subject = getEmailSubject('trigger-disabled')

    for (const recipient of recipients) {
      try {
        const html = await renderTriggerDisabledEmail({
          recipientName: recipient.name ?? undefined,
          workflowName: row.workflowName,
          reason,
          failedCount,
          manageLink,
        })
        const result = await sendEmail({
          to: recipient.email,
          subject,
          html,
          emailType: 'notifications',
        })
        if (!result.success) {
          logger.error('Trigger-disabled email was not sent', {
            webhookId,
            message: result.message,
          })
        }
      } catch (error) {
        logger.error('Failed to send trigger-disabled email', error, { webhookId })
      }
    }

    logger.info('Sent trigger-disabled notification', {
      webhookId,
      reason,
      recipientCount: recipients.length,
    })
  } catch (error) {
    logger.error('Failed to notify webhook auto-disable', error, { webhookId, reason })
  }
}
