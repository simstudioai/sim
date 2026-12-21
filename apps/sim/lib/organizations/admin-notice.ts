import { db } from '@sim/db'
import { member, user } from '@sim/db/schema'
import { and, asc, eq, gt, inArray } from 'drizzle-orm'
import { isAccountBlocked } from '@/lib/auth/ban'
import {
  continueOutboxHandler,
  type DeferredOutboxHandlerResult,
  type OutboxEventContext,
} from '@/lib/core/outbox/service'
import { sendEmail } from '@/lib/messaging/email/mailer'

/** Owners and admins emailed per outbox run; a larger organization continues in the next run. */
const RECIPIENT_PAGE_SIZE = 50

interface OrganizationAdminNotice {
  organizationId: string
  /** The last member emailed by an earlier run of this notice. */
  afterMemberId?: string
  /** Why the outbox runs the notice again when more recipients remain. */
  continueReason: string
  /** Called only when there is someone to email. */
  render(): Promise<{ subject: string; html: string }>
  onSendFailed(error: unknown): void
}

/**
 * Emails an organization's owners and admins from an outbox handler. Pages through them in member
 * order, checkpointing after each page, so everyone is covered once however many there are. One
 * failed send does not stop the others, and none is retried.
 */
export async function sendOrganizationAdminNotice(
  { organizationId, afterMemberId, continueReason, render, onSendFailed }: OrganizationAdminNotice,
  context: OutboxEventContext
): Promise<DeferredOutboxHandlerResult | undefined> {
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
        eq(member.organizationId, organizationId),
        inArray(member.role, ['owner', 'admin']),
        afterMemberId ? gt(member.id, afterMemberId) : undefined
      )
    )
    .orderBy(asc(member.id))
    .limit(RECIPIENT_PAGE_SIZE)
  if (recipients.length === 0) return

  const { subject, html } = await render()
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
      onSendFailed(error)
    }
  }
  await context.checkpointPayload({ afterMemberId: recipients[recipients.length - 1].memberId })
  if (recipients.length === RECIPIENT_PAGE_SIZE) return continueOutboxHandler(continueReason)
}
