import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BrevoGetTransactionalEmailParams,
  BrevoTransactionalEmailResponse,
} from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoSegment,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-transac-email-content */
export const brevoGetTransactionalEmailTool: ToolConfig<
  BrevoGetTransactionalEmailParams,
  BrevoTransactionalEmailResponse
> = {
  id: 'brevo_get_transactional_email',
  name: 'Brevo Get Transactional Email',
  description:
    'Get the personalized content of a sent transactional email and its delivery events, by the uuid that List Transactional Emails returns.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    uuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'uuid of the email sent to one recipient',
    },
  },
  request: {
    ...BREVO_READ,
    url: (params) => brevoUrl(`/smtp/emails/${brevoSegment(params.uuid, 'uuid')}`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        email: toStringOrNull(data.email),
        subject: toStringOrNull(data.subject),
        date: toStringOrNull(data.date),
        templateId: toNumberOrNull(data.templateId),
        attachmentCount: toNumberOrNull(data.attachmentCount),
        body: toStringOrNull(data.body),
        events: toArray(data.events).map((event) => {
          const entry = toRecord(event)
          return { name: toStringOrNull(entry.name), time: toStringOrNull(entry.time) }
        }),
      },
    }
  },
  outputs: {
    email: { type: 'string', description: 'Recipient email address', nullable: true },
    subject: { type: 'string', description: 'Subject', nullable: true },
    date: { type: 'string', description: 'When the email was sent', nullable: true },
    templateId: { type: 'number', description: 'Template ID', nullable: true },
    attachmentCount: { type: 'number', description: 'Number of attachments', nullable: true },
    body: { type: 'string', description: 'Content of the email as sent', nullable: true },
    events: {
      type: 'array',
      description: 'Events on the email, such as sent, delivered and opened',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Event name' },
          time: { type: 'string', description: 'When it happened' },
        },
      },
    },
  },
}
