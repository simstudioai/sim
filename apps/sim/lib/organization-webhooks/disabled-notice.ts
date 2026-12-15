import { db } from '@sim/db'
import { member, organization, organizationWebhookEndpoint, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, inArray } from 'drizzle-orm'
import { getEmailSubject, renderOrganizationWebhookDisabledEmail } from '@/components/emails'
import { isAccountBlocked } from '@/lib/auth/ban'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'

const logger = createLogger('OrganizationWebhookDisabledNotice')

/** More owners and admins than any organization has; bounds the read. */
const MAX_RECIPIENTS = 100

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
 * notice when the endpoint has since been turned back on, turned off again, or deleted. One
 * failed send does not stop the others, and none is retried.
 */
export async function sendOrganizationWebhookDisabledNotice(
  endpointId: string,
  disabledAt: string,
  signal: AbortSignal
): Promise<void> {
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
        inArray(member.role, ['owner', 'admin'])
      )
    )
    .limit(MAX_RECIPIENTS)

  const html = await renderOrganizationWebhookDisabledEmail({
    organizationName: endpoint.organizationName,
    endpointLabel: endpointLabel(endpoint.description, endpoint.url),
  })
  const subject = getEmailSubject('organization-webhook-disabled')
  for (const recipient of recipients) {
    if (isAccountBlocked(recipient)) continue
    signal.throwIfAborted()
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
}
