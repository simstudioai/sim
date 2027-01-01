import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import {
  BREVO_PAGE_COUNT_OUTPUT,
  BREVO_TRANSACTIONAL_EMAIL_PROPERTIES,
} from '@/tools/brevo/outputs'
import type {
  BrevoListTransactionalEmailsParams,
  BrevoTransactionalEmailsPageResponse,
} from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-transac-emails-list */
export const brevoListTransactionalEmailsTool: ToolConfig<
  BrevoListTransactionalEmailsParams,
  BrevoTransactionalEmailsPageResponse
> = {
  id: 'brevo_list_transactional_emails',
  name: 'Brevo List Transactional Emails',
  description:
    'Find sent transactional emails by recipient, template or message ID. Covers the last 30 days unless a date range of up to one month is given.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Recipient email address. Give email, templateId or messageId',
    },
    templateId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the template the emails were sent with',
    },
    messageId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message ID of the email',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Start date (YYYY-MM-DD); requires endDate, at most one month apart',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'End date (YYYY-MM-DD); requires startDate',
    },
    ...brevoPageParams(500, 1000),
  },
  request: {
    ...BREVO_READ,
    url: (params) => {
      const email = params.email?.trim()
      const templateId = parseIntegerParam(params.templateId, 'templateId', { min: 1 })
      const messageId = params.messageId?.trim()
      if (!email && templateId === undefined && !messageId) {
        throw new Error('Give an email, templateId or messageId to find emails by')
      }
      return brevoUrl('/smtp/emails', {
        email,
        templateId,
        messageId,
        startDate: params.startDate?.trim(),
        endDate: params.endDate?.trim(),
        ...brevoPageQuery(params, 1000),
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        emails: toArray(data.transactionalEmails).map((email) =>
          pickBrevo(email, BREVO_TRANSACTIONAL_EMAIL_PROPERTIES)
        ),
        count: toNumberOrNull(data.count),
      },
    }
  },
  outputs: {
    emails: {
      type: 'array',
      description: 'Sent emails on this page',
      items: { type: 'object', properties: BREVO_TRANSACTIONAL_EMAIL_PROPERTIES },
    },
    count: BREVO_PAGE_COUNT_OUTPUT,
  },
}
