import { db } from '@sim/db'
import { dataDrains, member, organization, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, gt, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderDataDrainFailingEmail } from '@/components/emails'
import { isAccountBlocked } from '@/lib/auth/ban'
import {
  continueOutboxHandler,
  type DeferredOutboxHandlerResult,
  type OutboxEventContext,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import { dataDrainIdParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { DATA_DRAIN_FAILING_NOTICE_EVENT } from '@/ee/data-drains/lib/failure-notice-event'

const logger = createLogger('DataDrainFailingNotice')

/** Owners and admins emailed per outbox run; a larger organization continues in the next run. */
const RECIPIENT_PAGE_SIZE = 50

const payloadSchema = z.object({
  drainId: z.string().min(1),
  lastSuccessAt: z.string().nullable(),
  /** The last member emailed by an earlier run of this notice. */
  afterMemberId: z.string().min(1).optional(),
})

/**
 * Emails the organization's owners and admins that a data drain is failing. Skips the notice when
 * the drain has since succeeded, been turned off, or been deleted. Pages through the recipients in
 * member order, checkpointing after each page. One failed send does not stop the others, and none
 * is retried.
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
        eq(member.organizationId, drain.organizationId),
        inArray(member.role, ['owner', 'admin']),
        afterMemberId ? gt(member.id, afterMemberId) : undefined
      )
    )
    .orderBy(asc(member.id))
    .limit(RECIPIENT_PAGE_SIZE)
  if (recipients.length === 0) return

  const html = await renderDataDrainFailingEmail({
    organizationName: drain.organizationName,
    drainName: drain.name,
    drainLink: `${getBaseUrl()}/o/${drain.organizationId}/settings/data-drains?${new URLSearchParams({ [dataDrainIdParam.key]: drainId })}`,
  })
  const subject = getEmailSubject('data-drain-failing')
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
      logger.error('Failed to send data drain failing notice', { drainId, error })
    }
  }
  await context.checkpointPayload({ afterMemberId: recipients[recipients.length - 1].memberId })
  if (recipients.length === RECIPIENT_PAGE_SIZE) {
    return continueOutboxHandler('Continue data drain failing notices')
  }
}

export const dataDrainFailingNoticeOutboxHandlers = {
  [DATA_DRAIN_FAILING_NOTICE_EVENT]: (rawPayload, context) =>
    sendDataDrainFailingNotice(payloadSchema.parse(rawPayload), context),
} satisfies OutboxHandlerRegistry
