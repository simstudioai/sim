import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getAccessControlConfig, isEmailBlockedByAccessControl } from '@/lib/auth/access-control'
import { processEmailData, shouldSkipForUnsubscribe } from '@/lib/messaging/email/prepare'
import { activeProviders, emailFallback } from '@/lib/messaging/email/providers'
import type {
  BatchEmailOptions,
  BatchSendEmailResult,
  EmailOptions,
  ProcessedEmailData,
  SendEmailResult,
} from '@/lib/messaging/email/types'

export type { EmailOptions, EmailType, SendEmailResult } from '@/lib/messaging/email/types'

const logger = createLogger('Mailer')

const SKIPPED_UNSUBSCRIBED_RESULT: SendEmailResult = {
  success: true,
  message: 'Email skipped (user unsubscribed)',
  data: { id: 'skipped-unsubscribed' },
}

const MOCK_EMAIL_RESULT: SendEmailResult = {
  success: true,
  message: 'Email logging successful (no email service configured)',
  data: { id: 'mock-email-id' },
}

const SKIPPED_BANNED_RESULT: SendEmailResult = {
  success: true,
  message: 'Email skipped (recipient on access-control ban list)',
  data: { id: 'skipped-banned' },
}

export function hasEmailService(): boolean {
  return activeProviders.length > 0
}

/**
 * Drop recipients that are on the AppConfig access-control ban list. Returns the
 * original options when nothing is banned, options narrowed to the allowed
 * recipients when some are, or `null` when every recipient is banned. Config is
 * cached (~30s TTL) with an env fallback, so a missing/unreachable AppConfig
 * fails open rather than blocking all mail.
 */
async function applyBanList(options: EmailOptions): Promise<EmailOptions | null> {
  const recipients = Array.isArray(options.to) ? options.to : [options.to]
  const config = await getAccessControlConfig()
  const allowed = recipients.filter((email) => !isEmailBlockedByAccessControl(email, config))
  if (allowed.length === 0) return null
  if (allowed.length === recipients.length) return options
  return { ...options, to: allowed.length === 1 ? allowed[0] : allowed }
}

export async function sendEmail(options: EmailOptions): Promise<SendEmailResult> {
  try {
    const allowed = await applyBanList(options)
    if (!allowed) {
      logger.info('Email not sent (recipient on access-control ban list):', {
        to: options.to,
        subject: options.subject,
        emailType: options.emailType,
      })
      return SKIPPED_BANNED_RESULT
    }

    if (await shouldSkipForUnsubscribe(allowed)) {
      logger.info('Email not sent (user unsubscribed):', {
        to: allowed.to,
        subject: allowed.subject,
        emailType: allowed.emailType,
      })
      return SKIPPED_UNSUBSCRIBED_RESULT
    }

    const data = processEmailData(allowed)

    if (activeProviders.length === 0) {
      logger.warn('Email not sent: no email service configured')
      return MOCK_EMAIL_RESULT
    }

    return await dispatchWithFallback(data)
  } catch (error) {
    logger.error('Error sending email:', error)
    return { success: false, message: 'Failed to send email' }
  }
}

async function dispatchWithFallback(data: ProcessedEmailData): Promise<SendEmailResult> {
  try {
    return await emailFallback.execute((provider) => provider.send(data))
  } catch (error) {
    logger.error('All email providers failed', error)
    return {
      success: false,
      message: getErrorMessage(error, 'All email providers failed'),
    }
  }
}
