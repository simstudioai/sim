import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import {
  type EmailSubjectType,
  getEmailSubject,
  renderTwoFactorChangedEmail,
  type TwoFactorChange,
} from '@/components/emails'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { getFromEmailAddress } from '@/lib/messaging/email/utils'

const logger = createLogger('TwoFactorNotify')

const SUBJECTS: Record<TwoFactorChange, EmailSubjectType> = {
  enabled: 'two-factor-enabled',
  changed: 'two-factor-changed',
  disabled: 'two-factor-disabled',
  reset: 'two-factor-reset',
}

/**
 * Emails the account owner that their second factor changed, so a change they did not make —
 * someone with their session removing or replacing it, or an administrator reset — reaches them
 * directly. Never throws: the change has already happened, and a failed email must not report it
 * as failed.
 */
export async function notifyTwoFactorChange(userId: string, change: TwoFactorChange) {
  try {
    const [owner] = await db
      .select({ name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
    if (!owner?.email) return

    const result = await sendEmail({
      to: owner.email,
      subject: getEmailSubject(SUBJECTS[change]),
      html: await renderTwoFactorChangedEmail(owner.name ?? '', change),
      from: getFromEmailAddress(),
      emailType: 'transactional',
    })
    if (!result.success) {
      logger.warn('Two-factor change email was not sent', { userId, change })
    }
  } catch (error) {
    logger.error('Failed to send two-factor change email', { userId, change, error })
  }
}
