import { db } from '@sim/db'
import { dataDrains, organization } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderDataDrainFailingEmail } from '@/components/emails'
import type {
  DeferredOutboxHandlerResult,
  OutboxEventContext,
  OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { hasEmailService } from '@/lib/messaging/email/mailer'
import { sendOrganizationAdminNotice } from '@/lib/organizations/admin-notice'
import { dataDrainIdParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { DATA_DRAIN_FAILING_NOTICE_EVENT } from '@/ee/data-drains/lib/failure-notice-event'

const logger = createLogger('DataDrainFailingNotice')

const payloadSchema = z.object({
  drainId: z.string().min(1),
  lastSuccessAt: z.string().nullable(),
  /** The last member emailed by an earlier run of this notice. */
  afterMemberId: z.string().min(1).optional(),
})

/**
 * Emails the organization's owners and admins that a data drain is failing. Skips the notice when
 * the drain has since succeeded, been turned off, or been deleted.
 */
async function sendDataDrainFailingNotice(
  { drainId, lastSuccessAt, afterMemberId }: z.output<typeof payloadSchema>,
  context: OutboxEventContext
): Promise<DeferredOutboxHandlerResult | undefined> {
  const [drain] = await db
    .select({
      name: dataDrains.name,
      enabled: dataDrains.enabled,
      lastSuccessAt: dataDrains.lastSuccessAt,
      organizationId: dataDrains.organizationId,
      organizationName: organization.name,
    })
    .from(dataDrains)
    .innerJoin(organization, eq(organization.id, dataDrains.organizationId))
    .where(eq(dataDrains.id, drainId))
    .limit(1)
  if (!drain?.enabled || (drain.lastSuccessAt?.toISOString() ?? null) !== lastSuccessAt) return
  if (!hasEmailService()) {
    logger.info('Data drain failing notice skipped because email is not configured', { drainId })
    return
  }

  return sendOrganizationAdminNotice(
    {
      organizationId: drain.organizationId,
      afterMemberId,
      continueReason: 'Continue data drain failing notices',
      render: async () => ({
        subject: getEmailSubject('data-drain-failing'),
        html: await renderDataDrainFailingEmail({
          organizationName: drain.organizationName,
          drainName: drain.name,
          drainLink: `${getBaseUrl()}/o/${drain.organizationId}/settings/data-drains?${new URLSearchParams({ [dataDrainIdParam.key]: drainId })}`,
        }),
      }),
      onSendFailed: (error) =>
        logger.error('Failed to send data drain failing notice', { drainId, error }),
    },
    context
  )
}

export const dataDrainFailingNoticeOutboxHandlers = {
  [DATA_DRAIN_FAILING_NOTICE_EVENT]: (rawPayload, context) =>
    sendDataDrainFailingNotice(payloadSchema.parse(rawPayload), context),
} satisfies OutboxHandlerRegistry
