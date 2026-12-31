import { db } from '@sim/db'
import { meeting, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq } from 'drizzle-orm'
import { renderMeetingSharedEmail } from '@/components/emails/render'
import { getEmailSubject } from '@/components/emails/subjects'
import { RateLimiter } from '@/lib/core/rate-limiter'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import { cleanEmailName } from '@/lib/messaging/email/utils'
import { organizationRoutes } from '@/lib/navigation/paths'

const logger = createLogger('MeetingShareEmail')
const rateLimiter = new RateLimiter()

const HOUR_MS = 3_600_000
const SEND_CONCURRENCY = 5
const NAME_MAX_LENGTH = 80

/** Sharing, unsharing and resending over and over must not become a way to flood an inbox. */
const PER_RECIPIENT = { maxTokens: 10, refillRate: 10, refillIntervalMs: HOUR_MS }
const PER_SENDER = { maxTokens: 200, refillRate: 200, refillIntervalMs: HOUR_MS }

interface Recipient {
  userId: string
  email: string
}

/**
 * A name as the email shows it. Titles can come from outside the organization, so anything mail
 * apps would turn into a link is broken up: the only link is Sim's own.
 */
function unlinkedName(name: string): string {
  return cleanEmailName(name, NAME_MAX_LENGTH)
    .replace(/:\/\//g, ': //')
    .replace(/\.(?=[\p{L}\p{N}])/gu, '. ')
}

async function withinLimits(senderId: string, recipientId: string): Promise<boolean> {
  for (const [key, config] of [
    [`meeting-share-email:${senderId}:${recipientId}`, PER_RECIPIENT],
    [`meeting-share-email:${senderId}`, PER_SENDER],
  ] as const) {
    const { allowed } = await rateLimiter.checkRateLimitDirect(key, config, { failClosed: true })
    if (!allowed) return false
  }
  return true
}

/** One person's, telling whether it was sent. Never throws, so that it costs nobody else theirs. */
async function sendShareEmail(
  actor: MeetingActor,
  recipient: Recipient,
  html: string
): Promise<boolean> {
  try {
    if (!(await withinLimits(actor.userId, recipient.userId))) return false
    const result = await sendEmail({
      to: recipient.email,
      subject: getEmailSubject('meeting-shared'),
      html,
      emailType: 'transactional',
    })
    return result.success
  } catch (error) {
    logger.error('Failed to send a meeting share email', { error: getErrorMessage(error) })
    return false
  }
}

/**
 * Tells people a meeting was shared with them, returning those whose email was not sent. Access is
 * already theirs, so this never throws.
 */
export async function sendShareEmails(
  actor: MeetingActor,
  meetingId: string,
  recipients: Recipient[]
): Promise<string[]> {
  if (recipients.length === 0) return []
  const everyone = recipients.map((recipient) => recipient.userId)
  if (!hasEmailService()) return everyone
  try {
    const [shared] = await db
      .select({ title: meeting.title, ownerName: user.name })
      .from(meeting)
      .innerJoin(user, eq(user.id, meeting.ownerUserId))
      .where(and(eq(meeting.id, meetingId), ownedMeetings(actor)))
    if (!shared) return everyone
    const html = await renderMeetingSharedEmail({
      ownerName: unlinkedName(shared.ownerName) || 'A colleague',
      meetingTitle: unlinkedName(shared.title) || 'Untitled meeting',
      meetingLink: `${getBaseUrl()}${organizationRoutes(actor.organizationId).meeting(meetingId)}`,
    })
    const sent = await mapWithConcurrency(recipients, SEND_CONCURRENCY, (recipient) =>
      sendShareEmail(actor, recipient, html)
    )
    return everyone.filter((_, index) => !sent[index])
  } catch (error) {
    logger.error('Failed to send meeting share emails', {
      meetingId,
      error: getErrorMessage(error),
    })
    return everyone
  }
}
