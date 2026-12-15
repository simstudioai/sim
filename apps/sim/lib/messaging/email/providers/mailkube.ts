import { Mailkube } from '@mailkube/mailkube-node'
import { env } from '@/lib/core/config/env'
import type { MailProvider, ProcessedEmailData, SendEmailResult } from '@/lib/messaging/email/types'

/**
 * Mailkube through its official SDK. Attachments go without a disposition: the API has
 * none, and platform mail only sends regular attachments.
 */
export function createMailkubeProvider(): MailProvider | null {
  // A mounted secret often ends in a newline, which the SDK refuses at construction.
  const apiKey = env.MAILKUBE_API_KEY?.trim()
  if (!apiKey) return null
  const client = new Mailkube({ apiKey, userAgentSuffix: 'sim' })

  return {
    name: 'mailkube',
    async send(data: ProcessedEmailData): Promise<SendEmailResult> {
      const email = await client.emails.send({
        from: data.senderEmail,
        to: data.to,
        subject: data.subject,
        html: data.html,
        text: data.text,
        replyTo: data.replyTo,
        headers: Object.keys(data.headers).length > 0 ? data.headers : undefined,
        attachments: data.attachments?.map((att) => ({
          filename: att.filename,
          content: att.content,
          contentType: att.contentType,
        })),
      })
      return {
        success: true,
        message: 'Email sent successfully via Mailkube',
        data: { id: email.id },
      }
    },
  }
}
