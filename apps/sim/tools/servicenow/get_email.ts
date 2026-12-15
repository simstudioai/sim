import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type { ServiceNowGetEmailParams, ServiceNowGetEmailResponse } from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readRecord,
  readString,
  toRecordObject,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Reads a recipient list, dropping the blank entries the Email API returns for an empty list. */
function readAddresses(record: Record<string, unknown>, key: string): string[] {
  const value = record[key]
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
}

export const getEmailTool: ToolConfig<ServiceNowGetEmailParams, ServiceNowGetEmailResponse> = {
  id: 'servicenow_get_email',
  name: 'Get ServiceNow Email',
  description:
    'Read an email record (sys_email) through the ServiceNow Email API: recipients, subject, body, and its delivery type and processing state. Use it with the id from Send ServiceNow Email to confirm the instance sent the message.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    emailSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the email record, e.g. the id returned by Send ServiceNow Email.',
    },
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated fields to return (e.g., "id,type,state,error"). Leave empty for every field.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const searchParams = new URLSearchParams()
      const fields = params.fields?.trim()
      if (fields) searchParams.set('sysparm_fields', fields)
      return withQueryString(
        `${baseUrl}/api/now/v1/email/${safeUrlPathSegment(params.emailSysId, 'emailSysId')}`,
        searchParams
      )
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const email = toRecordObject(data.result)

    return {
      success: true,
      output: {
        id: readString(email, 'id'),
        subject: readString(email, 'subject'),
        to: readAddresses(email, 'to'),
        cc: readAddresses(email, 'cc'),
        bcc: readAddresses(email, 'bcc'),
        html: readString(email, 'html'),
        text: readString(email, 'text'),
        importance: readString(email, 'importance'),
        headers: readRecord(email, 'headers'),
        type: readString(email, 'type'),
        state: readString(email, 'state'),
        errorMessage: readString(email, 'error'),
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'sys_id of the email record', nullable: true },
    subject: { type: 'string', description: 'Subject of the email', nullable: true },
    to: {
      type: 'array',
      description: 'Addresses of the direct recipients',
      items: { type: 'string', description: 'Email address' },
    },
    cc: {
      type: 'array',
      description: 'Addresses of the copied recipients',
      items: { type: 'string', description: 'Email address' },
    },
    bcc: {
      type: 'array',
      description: 'Addresses of the blind-copied recipients',
      items: { type: 'string', description: 'Email address' },
    },
    html: { type: 'string', description: 'HTML body of the email', nullable: true },
    text: { type: 'string', description: 'Plain-text body of the email', nullable: true },
    importance: { type: 'string', description: 'Importance of the email', nullable: true },
    headers: {
      type: 'json',
      description: 'Email headers as an object of names to values',
      nullable: true,
    },
    type: {
      type: 'string',
      description:
        'Direction and delivery status: received, received-ignored, send-ready, sent, send-failed, or send-ignored',
      nullable: true,
    },
    state: {
      type: 'string',
      description:
        'Whether the instance has processed the email: ready, processed, ignored, or error',
      nullable: true,
    },
    errorMessage: {
      type: 'string',
      description:
        "The email's error field, which the Email API status link reads alongside type and state",
      nullable: true,
    },
  },
}
