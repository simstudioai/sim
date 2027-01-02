import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BrevoSendEmailParams, BrevoSendEmailResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoArray,
  brevoBody,
  brevoList,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import type { InternalToolConfig } from '@/tools/types'

/**
 * Recipients given as a JSON array of `{ email, name }` objects, or as comma-separated email
 * addresses.
 */
function recipients(value: unknown, name: string): unknown[] | undefined {
  if (typeof value === 'string' && !value.trim().startsWith('[')) {
    return brevoList(value, name)?.map((email) => ({ email }))
  }
  return brevoArray(value, name)
}

function sender(params: BrevoSendEmailParams): Record<string, unknown> | undefined {
  const id = parseIntegerParam(params.senderId, 'senderId', { min: 1 })
  if (id !== undefined) return { id }
  const email = params.senderEmail?.trim()
  if (!email) return undefined
  return brevoBody({ email, name: params.senderName?.trim() })
}

function replyTo(params: BrevoSendEmailParams): Record<string, unknown> | undefined {
  const email = params.replyToEmail?.trim()
  if (!email) return undefined
  return brevoBody({ email, name: params.replyToName?.trim() })
}

const RECIPIENTS_HINT =
  'Comma-separated email addresses, or a JSON array such as [{"email": "ada@example.com", "name": "Ada"}]'

/** The email under Brevo's names; picked files are added to `attachment` by the operation. */
function emailBody(params: BrevoSendEmailParams): Record<string, unknown> {
  const to = recipients(params.to, 'to')
  const messageVersions = brevoArray(params.messageVersions, 'messageVersions')
  if (!to?.length && !messageVersions?.length) {
    throw new Error('Give the recipients in to, or messageVersions')
  }
  return brevoBody({
    sender: sender(params),
    to,
    cc: recipients(params.cc, 'cc'),
    bcc: recipients(params.bcc, 'bcc'),
    replyTo: replyTo(params),
    subject: params.subject?.trim(),
    htmlContent: params.htmlContent?.trim() ? params.htmlContent : undefined,
    textContent: params.textContent?.trim() ? params.textContent : undefined,
    templateId: parseIntegerParam(params.templateId, 'templateId', { min: 1 }),
    params: parseJsonObjectParam(params.params, 'params'),
    tags: brevoList(params.tags, 'tags'),
    scheduledAt: params.scheduledAt?.trim(),
    batchId: params.batchId?.trim(),
    headers: parseJsonObjectParam(params.headers, 'headers'),
    attachment: brevoArray(params.attachment, 'attachment'),
    messageVersions,
  })
}

/** https://developers.brevo.com/reference/send-transac-email */
export const brevoSendEmailTool: InternalToolConfig<BrevoSendEmailParams, BrevoSendEmailResponse> =
  {
    id: 'brevo_send_email',
    name: 'Brevo Send Email',
    description:
      'Send a transactional email now or at a scheduled time, from inline HTML or text or from a template with params. Supports cc, bcc, reply-to, tags, attached files or attachments by URL or base64, and personalized message versions.',
    version: '1.0.0',
    effect: 'write',
    oauth: BREVO_OAUTH,
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    params: {
      ...BREVO_AUTH_PARAMS,
      to: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: `Recipients. ${RECIPIENTS_HINT}. Required unless messageVersions is given`,
      },
      senderEmail: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'From email address, a verified sender. Required without a template',
      },
      senderName: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'From name, up to 70 characters',
      },
      senderId: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Sender ID to use instead of senderEmail (picks its dedicated IP pool)',
      },
      subject: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Subject. Required without a template',
      },
      htmlContent: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'HTML body. Required without a template; ignored with one',
      },
      textContent: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Plain text body; ignored with a template',
      },
      templateId: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'ID of a transactional template to send',
      },
      params: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Values for the template placeholders, such as {"FNAME": "Ada", "ORDER": "1234"}',
      },
      cc: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: `Cc recipients. ${RECIPIENTS_HINT}`,
      },
      bcc: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: `Bcc recipients. ${RECIPIENTS_HINT}`,
      },
      replyToEmail: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Reply-to email address',
      },
      replyToName: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Reply-to name, up to 70 characters',
      },
      tags: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Tags to filter the email by in reports, comma-separated',
      },
      scheduledAt: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Send later at this UTC date-time with a timezone, such as 2026-02-01T09:00:00.000+01:00. Delivery may be up to 5 minutes late',
      },
      batchId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'UUIDv4 of the scheduled batch; Brevo generates one when left empty',
      },
      headers: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Custom non-standard headers, such as {"X-Mailin-custom": "order-1234", "IdempotencyKey": "abc-123"}. Names are converted to Title-Case',
      },
      attachment: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Attachments as a JSON array of {"url": "https://..."} or {"content": "<base64>", "name": "invoice.pdf"}',
      },
      files: {
        type: 'file[]',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Files to attach, up to 14 MB in total. Brevo takes common document, image, audio, video and archive types',
      },
      messageVersions: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Personalized versions as a JSON array, each with its own "to" and optional params, subject, htmlContent, textContent, cc, bcc and replyTo. Up to 2000 recipients in all, 99 per version',
      },
    },
    operation: {
      input: (params) => ({
        accessToken: params.accessToken,
        body: emailBody(params),
        files: params.files,
      }),
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      return {
        success: true,
        output: {
          messageId: toStringOrNull(data.messageId),
          messageIds: toArray(data.messageIds).filter((id): id is string => typeof id === 'string'),
          batchId: toStringOrNull(data.batchId),
        },
      }
    },
    outputs: {
      messageId: { type: 'string', description: 'Message ID of the email', nullable: true },
      messageIds: {
        type: 'array',
        description: 'Message IDs, one per message version',
        items: { type: 'string' },
      },
      batchId: {
        type: 'string',
        description: 'Batch ID of a scheduled send',
        nullable: true,
      },
    },
  }
