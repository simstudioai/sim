import { db } from '@sim/db'
import { organization, organizationWebhookEndpoint } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { getEmailSubject, renderOrganizationWebhookDisabledEmail } from '@/components/emails'
import type { DeferredOutboxHandlerResult, OutboxEventContext } from '@/lib/core/outbox/service'
import { hasEmailService } from '@/lib/messaging/email/mailer'
import { sendOrganizationAdminNotice } from '@/lib/organizations/admin-notice'

const logger = createLogger('OrganizationWebhookDisabledNotice')

interface DisabledNoticePayload {
  endpointId: string
  disabledAt: string
  /** The last member emailed by an earlier run of this notice. */
  afterMemberId?: string
}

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
 * notice when the endpoint has since been turned back on, turned off again, or deleted.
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

  return sendOrganizationAdminNotice(
    {
      organizationId: endpoint.organizationId,
      afterMemberId,
      continueReason: 'Continue organization webhook disabled notices',
      render: async () => ({
        subject: getEmailSubject('organization-webhook-disabled'),
        html: await renderOrganizationWebhookDisabledEmail({
          organizationName: endpoint.organizationName,
          endpointLabel: endpointLabel(endpoint.description, endpoint.url),
        }),
      }),
      onSendFailed: (error) =>
        logger.error('Failed to send webhook disabled notice', { endpointId, error }),
    },
    context
  )
}
