import { toBooleanFromInput } from '@sim/utils/coerce'
import type { BrevoTemplateFieldParams } from '@/tools/brevo/types'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

/** Optional fields shared by Create Template and Update Template. */
export const TEMPLATE_FIELD_PARAMS = {
  senderEmail: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'From email address, a verified sender. Give senderEmail or senderId',
  },
  senderName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'From name',
  },
  senderId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Sender ID to use instead of senderEmail',
  },
  htmlContent: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'HTML body, more than 10 characters. Give htmlContent or htmlUrl',
  },
  htmlUrl: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'URL of the HTML body',
  },
  replyTo: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Reply-to email address',
  },
  toField: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Personalized To field, such as {FNAME} {LNAME}, or {{contact.FNAME}} {{contact.LNAME}} when params are used',
  },
  tag: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Tag of the template',
  },
  attachmentUrl: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Public URL of a file to attach to every email sent with the template',
  },
  isActive: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the template is active and can be sent',
  },
} as const satisfies ToolConfig['params']

/** The template fields under Brevo's names; Brevo takes the sender by email or by ID, not both. */
export function templateFieldsBody(params: BrevoTemplateFieldParams): Record<string, unknown> {
  const senderId = parseIntegerParam(params.senderId, 'senderId', { min: 1 })
  const senderEmail = params.senderEmail?.trim()
  const senderName = params.senderName?.trim()
  if (senderName && senderId === undefined && !senderEmail) {
    throw new Error('Give a senderEmail or senderId with senderName')
  }
  if (params.htmlContent?.trim() && params.htmlUrl?.trim()) {
    throw new Error('Give htmlContent or htmlUrl, not both')
  }
  const sender =
    senderId !== undefined
      ? { id: senderId, ...(senderName ? { name: senderName } : {}) }
      : senderEmail
        ? { email: senderEmail, ...(senderName ? { name: senderName } : {}) }
        : undefined
  return {
    templateName: params.templateName?.trim(),
    subject: params.subject?.trim(),
    sender,
    htmlContent: params.htmlContent?.trim() ? params.htmlContent : undefined,
    htmlUrl: params.htmlUrl?.trim(),
    replyTo: params.replyTo?.trim(),
    toField: params.toField?.trim(),
    tag: params.tag?.trim(),
    attachmentUrl: params.attachmentUrl?.trim(),
    isActive: toBooleanFromInput(params.isActive),
  }
}
