import { getEmailSubject, renderPasswordResetEmail } from '@/components/emails'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import { getFromEmailAddress } from '@/lib/messaging/email/utils'

/**
 * Better Auth's `sendResetPassword`: emails the reset link, and throws when it cannot, so the
 * request never reports a link that was not sent. Without an email provider the mailer only logs
 * and answers with success, so that case is refused here before anything is rendered.
 */
export async function sendPasswordResetEmail({
  user,
  url,
}: {
  user: { name: string | null; email: string }
  url: string
}): Promise<void> {
  if (!hasEmailService()) {
    throw new Error('Cannot send reset password email: no email service is configured')
  }

  const html = await renderPasswordResetEmail(user.name || '', url)

  const result = await sendEmail({
    to: user.email,
    subject: getEmailSubject('reset-password'),
    html,
    from: getFromEmailAddress(),
    emailType: 'transactional',
  })

  if (!result.success) {
    throw new Error(`Failed to send reset password email: ${result.message}`)
  }
}
