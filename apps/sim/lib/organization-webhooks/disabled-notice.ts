import { db } from '@sim/db'
import { member, organization, organizationWebhookEndpoint, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, gt, inArray } from 'drizzle-orm'
import { getEmailSubject, renderOrganizationWebhookDisabledEmail } from '@/components/emails'
import { isAccountBlocked } from '@/lib/auth/ban'
import {
  continueOutboxHandler,
  type DeferredOutboxHandlerResult,
  type OutboxEventContext,
} from '@/lib/core/outbox/service'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'

const logger = createLogger('OrganizationWebhookDisabledNotice')

interface DisabledNoticePayload {
  endpointId: string
  disabledAt: string
  /** The last member emailed by an earlier run of this notice. */
  afterMemberId?: string
}

/** Owners and admins emailed per outbox run; a larger organization continues in the next run. */
const RECIPIENT_PAGE_SIZE = 50

function endpointLabel(description: string | null, url: string): string {
  if (description?.trim()) return description.trim()
  try {
    return new URL(url).host
  } catch {
    return 'an endpoint'
  }
}

/**
 * Emails the organization's owners and admins that Sim turned off a failing endpoint. Skips the
 * notice when the endpoint has since been turned back on, turned off again, or deleted. Pages
 * through the recipients in member order, checkpointing after each page, so every owner and admin
 * is covered once however many there are. One failed send does not stop the others, and none is
 * retried.
 */
export async function sendOrganizationWebhookDisabledNotice(
  { endpointId, disabledAt, afterMemberId }: DisabledNoticePayload,
  context: OutboxEventContext
): Promise<DeferredOutboxHandlerResult | undefined> {
  const [endpoint] = await db
    .select({
      organizationId: organizationWebhookEndpoint.organizationId,
      organizationName: organization.name,
      url: organizationWebhookEndpoint.url,
      description: organizationWebhookEndpoint.description,
      disabledReason: organizationWebhookEndpoint.disabledReason,
      disabledAt: organizationWebhookEndpoint.disabledAt,
    })
    .from(organizationWebhookEndpoint)
    .innerJoin(organization, eq(organization.id, organizationWebhookEndpoint.organizationId))
    .where(eq(organizationWebhookEndpoint.id, endpointId))
    .limit(1)
  if (
    !endpoint ||
    endpoint.disabledReason !== 'failing' ||
    endpoint.disabledAt?.toISOString() !== disabledAt
  ) {
    return
  }
  if (!hasEmailService()) {
    logger.info('Webhook disabled notice skipped because email is not configured', { endpointId })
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
        eq(member.organizationId, endpoint.organizationId),
        inArray(member.role, ['owner', 'admin']),
        afterMemberId ? gt(member.id, afterMemberId) : undefined
      )
    )
    .orderBy(asc(member.id))
    .limit(RECIPIENT_PAGE_SIZE)
  if (recipients.length === 0) return

  const html = await renderOrganizationWebhookDisabledEmail({
    organizationName: endpoint.organizationName,
    endpointLabel: endpointLabel(endpoint.description, endpoint.url),
  })
  const subject = getEmailSubject('organization-webhook-disabled')
  for (const recipient of recipients) {
    if (isAccountBlocked(recipient)) continue
    context.signal.throwIfAborted()
    try {
      const result = await sendEmail({
        to: recipient.email,
        subject,
        html,
        emailType: 'transactional',
      })
      if (!result.success) throw new Error(result.message)
    } catch (error) {
      logger.error('Failed to send webhook disabled notice', { endpointId, error })
    }
  }
  await context.checkpointPayload({ afterMemberId: recipients[recipients.length - 1].memberId })
  if (recipients.length === RECIPIENT_PAGE_SIZE) {
    return continueOutboxHandler('Continue organization webhook disabled notices')
  }
}
