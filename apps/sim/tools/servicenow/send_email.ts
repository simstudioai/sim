import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowSendEmailParams,
  ServiceNowSendEmailResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  isRecord,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readRecordArray,
  readString,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

/** The Email API caps each of `to`, `cc`, and `bcc` at 100 addresses. */
const MAX_RECIPIENTS = 100

/**
 * Normalizes a recipient list given as an array, its JSON text, or comma-separated addresses
 * into trimmed, non-blank addresses.
 */
function parseRecipients(value: unknown, name: string): string[] {
  if (value === undefined || value === null) return []
  let list: unknown = value
  if (typeof value === 'string') {
    const text = value.trim()
    list = text.startsWith('[') ? JSON.parse(text) : text.split(',')
  }
  if (!Array.isArray(list) || !list.every((entry) => typeof entry === 'string')) {
    throw new Error(`${name} must be an array of email addresses`)
  }
  const addresses = list.map((entry: string) => entry.trim()).filter(Boolean)
  if (addresses.length > MAX_RECIPIENTS) {
    throw new Error(`${name} can hold at most ${MAX_RECIPIENTS} addresses`)
  }
  return addresses
}

const recipientDescription =
  'as a JSON array of addresses (e.g., ["User1 <user1@example.com>", "user2@example.com"]) or a comma-separated list. At most 100.'

export const sendEmailTool: ToolConfig<ServiceNowSendEmailParams, ServiceNowSendEmailResponse> = {
  id: 'servicenow_send_email',
  name: 'Send ServiceNow Email',
  description:
    'Send an email through the ServiceNow Email API, which creates an outbound record on sys_email for the instance to deliver, optionally associated with a record (for example an incident) so it appears in that record activity. Requires the email_api_send role.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    to: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description: `Direct recipients, ${recipientDescription}`,
    },
    cc: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: `Copied recipients, ${recipientDescription}`,
    },
    bcc: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: `Blind-copied recipients, ${recipientDescription}`,
    },
    subject: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subject of the email',
    },
    text: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Plain-text body of the email',
    },
    html: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'HTML body of the email',
    },
    importance: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Importance of the email (the importance field on sys_email)',
    },
    headers: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Extra email headers as a JSON object of names to values (e.g., {"X-Custom": "header"})',
    },
    tableName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Table of the record to associate the email with (e.g., incident). Requires tableRecordId.',
    },
    tableRecordId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'sys_id of the record to associate the email with. Requires tableName.',
    },
  },

  request: {
    url: (params) => `${normalizeInstanceUrl(params.instanceUrl)}/api/now/v1/email`,
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const to = parseRecipients(params.to, 'to')
      if (to.length === 0) throw new Error('At least one recipient in to is required')
      const cc = parseRecipients(params.cc, 'cc')
      const bcc = parseRecipients(params.bcc, 'bcc')

      const tableName = params.tableName?.trim()
      const tableRecordId = params.tableRecordId?.trim()
      if (Boolean(tableName) !== Boolean(tableRecordId)) {
        throw new Error('tableName and tableRecordId must be provided together')
      }

      let headers: unknown = params.headers
      if (typeof headers === 'string') headers = headers.trim() ? JSON.parse(headers) : undefined
      if (headers !== undefined && headers !== null && !isRecord(headers)) {
        throw new Error('headers must be a JSON object')
      }

      const body: Record<string, unknown> = { to }
      if (cc.length > 0) body.cc = cc
      if (bcc.length > 0) body.bcc = bcc
      if (params.subject) body.subject = params.subject
      if (params.text) body.text = params.text
      if (params.html) body.html = params.html
      if (params.importance?.trim()) body.importance = params.importance.trim()
      if (isRecord(headers) && Object.keys(headers).length > 0) body.headers = headers
      if (tableName && tableRecordId) {
        body.table_name = tableName
        body.table_record_id = tableRecordId
      }
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = toRecordObject(data.result)

    return {
      success: true,
      output: {
        id: readString(result, 'id'),
        links: readRecordArray(result, 'links').map((link) => ({
          rel: readString(link, 'rel'),
          href: readString(link, 'href'),
        })),
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'sys_id of the created email record', nullable: true },
    links: {
      type: 'array',
      description: 'Email API links to the created email record',
      items: {
        type: 'object',
        properties: {
          rel: {
            type: 'string',
            description:
              'Link type: "self" (the full email record) or "status" (only its id, type, state, and error fields)',
            nullable: true,
          },
          href: {
            type: 'string',
            description: 'Email API path for the record, e.g. /now/v1/email/{id}',
            nullable: true,
          },
        },
      },
    },
  },
}
