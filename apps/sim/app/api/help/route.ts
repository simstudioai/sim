import { createLogger, getRequestContext } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { getRequestConfirmationSubject, renderHelpConfirmationEmail } from '@/components/emails'
import { helpFormBodySchema, helpReportPageSchema } from '@/lib/api/contracts/common'
import { validationErrorResponse } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import {
  isMultipartFieldValidationError,
  isPayloadSizeLimitError,
  MAX_MULTIPART_OVERHEAD_BYTES,
  readFormDataWithLimit,
} from '@/lib/core/utils/stream-limits'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { getFromEmailAddress, getHelpEmailAddress } from '@/lib/messaging/email/utils'
import { MAX_WORKSPACE_FORMDATA_FILE_SIZE } from '@/lib/uploads/shared/types'
import { getExtensionFromMimeType } from '@/lib/uploads/utils/file'
import { sniffImageContentType } from '@/lib/uploads/utils/validation'

const logger = createLogger('HelpAPI')

/**
 * The form can carry several image attachments with no server-side count
 * cap, so this reuses the repo's largest existing per-request form-data
 * multipart bound rather than an arbitrary smaller limit
 * that could reject a legitimate multi-image submission.
 */
const MAX_HELP_FORM_BYTES = MAX_WORKSPACE_FORMDATA_FILE_SIZE + MAX_MULTIPART_OVERHEAD_BYTES

export const POST = withRouteHandler(async (req: NextRequest) => {
  try {
    const session = await getSession()
    if (!session?.user?.email) {
      logger.warn('Unauthorized help request attempt')
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    const email = session.user.email

    const formData = await readFormDataWithLimit(req, {
      maxBytes: MAX_HELP_FORM_BYTES,
      label: 'Help request form data',
    })

    const subject = formData.get('subject') as string
    const message = formData.get('message') as string
    const type = formData.get('type') as string
    const workflowId = formData.get('workflowId') as string | null
    const workspaceId = formData.get('workspaceId') as string
    const userAgent = formData.get('userAgent') as string | null
    const page = helpReportPageSchema.safeParse(formData.get('page')).data

    logger.info('Processing help request', {
      type,
      email: `${email.substring(0, 3)}***`, // Log partial email for privacy
    })

    const validationResult = helpFormBodySchema.safeParse({
      subject,
      message,
      type,
    })

    if (!validationResult.success) {
      logger.warn('Invalid help request data', {
        issues: validationResult.error.issues,
      })
      return validationErrorResponse(validationResult.error)
    }

    const images: { filename: string; content: Buffer; contentType: string }[] = []

    for (const [key, value] of formData.entries()) {
      if (key.startsWith('image_') && typeof value !== 'string') {
        if (value && 'arrayBuffer' in value) {
          const buffer = Buffer.from(await value.arrayBuffer())
          // The bytes decide the type and the name's extension; the declared type never does.
          const contentType = sniffImageContentType(buffer)
          if (!contentType) {
            return NextResponse.json(
              { error: 'Attach PNG, JPEG, GIF or WebP images only' },
              { status: 400 }
            )
          }
          const baseName = (value.name || `image_${key.split('_')[1]}`).replace(/\.[^.]*$/, '')
          images.push({
            filename: `${baseName || 'image'}.${getExtensionFromMimeType(contentType)}`,
            content: buffer,
            contentType,
          })
        }
      }
    }

    const userId = session.user.id
    const client = getRequestContext()?.client
    const app = client ? [client.surface, client.version].filter(Boolean).join(' ') : 'N/A'
    let emailText = `
Type: ${type}
From: ${email}
User ID: ${userId}
Workspace ID: ${workspaceId ?? 'N/A'}
Workflow ID: ${workflowId ?? 'N/A'}
Page: ${page ?? 'N/A'}
App: ${app}
Browser: ${userAgent ?? 'N/A'}

${message}
    `

    if (images.length > 0) {
      emailText += `\n\n${images.length} image(s) attached.`
    }

    const emailResult = await sendEmail({
      to: [getHelpEmailAddress()],
      subject: `[${type.toUpperCase()}] ${subject}`,
      text: emailText,
      from: getFromEmailAddress(),
      replyTo: email,
      emailType: 'transactional',
      attachments: images.map((image) => ({
        filename: image.filename,
        content: image.content.toString('base64'),
        contentType: image.contentType,
        disposition: 'attachment',
      })),
    })

    if (!emailResult.success) {
      logger.error('Error sending help request email', emailResult.message)
      return NextResponse.json({ error: 'Failed to send email' }, { status: 500 })
    }

    logger.info('Help request email sent successfully')

    try {
      const confirmationHtml = await renderHelpConfirmationEmail(
        type as 'bug' | 'feedback' | 'feature_request' | 'other',
        images.length
      )

      await sendEmail({
        to: [email],
        subject: getRequestConfirmationSubject(subject, type),
        html: confirmationHtml,
        from: getFromEmailAddress(),
        replyTo: getHelpEmailAddress(),
        emailType: 'transactional',
      })
    } catch (err) {
      logger.warn('Failed to send confirmation email', err)
    }

    return NextResponse.json(
      { success: true, message: 'Help request submitted successfully' },
      { status: 200 }
    )
  } catch (error) {
    if (isMultipartFieldValidationError(error)) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (isPayloadSizeLimitError(error)) {
      logger.warn('Help request form data too large', { message: error.message })
      return NextResponse.json(
        { error: `Request body exceeds the maximum allowed size of ${MAX_HELP_FORM_BYTES} bytes` },
        { status: 413 }
      )
    }
    if (error instanceof Error && error.message.includes('not configured')) {
      logger.error('Email service configuration error', error)
      return NextResponse.json(
        {
          error:
            'Email service configuration error. Please check your email service configuration.',
        },
        { status: 500 }
      )
    }

    logger.error('Error processing help request', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
})
