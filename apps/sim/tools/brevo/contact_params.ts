import { toBooleanFromInput } from '@sim/utils/coerce'
import type { BrevoContactFieldParams } from '@/tools/brevo/types'
import { brevoIdList, brevoList } from '@/tools/brevo/utils'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-contact-info */
export const IDENTIFIER_TYPE_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description:
    'What the identifier is: email_id, contact_id, ext_id, phone_id (SMS attribute), whatsapp_id or landline_number_id. Without it only an email or contact ID works (and an SMS number on Get Contact)',
} as const satisfies ToolConfig['params'][string]

/** Fields shared by Create Contact and Update Contact. */
export const CONTACT_FIELD_PARAMS = {
  attributes: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Attribute values keyed by attribute name in capitals, such as {"FIRSTNAME": "Ada", "SMS": "+15551234567"}. The attributes must exist in the account',
  },
  extId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Your own ID for the contact (ext_id)',
  },
  listIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'IDs of the lists to add the contact to, comma-separated',
  },
  emailBlacklisted: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Block (true) or allow (false) email campaigns to the contact',
  },
  smsBlacklisted: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Block (true) or allow (false) SMS campaigns to the contact',
  },
  smtpBlacklistSender: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Sender email addresses whose transactional emails the contact must not receive, comma-separated. On Create Contact, only with Update If Exists on',
  },
  forceMerge: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Merge with an existing contact that shares an identifier (email, SMS, ext_id, WhatsApp or landline); the most recently changed contact wins',
  },
} as const satisfies ToolConfig['params']

/** The body fields both contact writes send, under Brevo's names. */
export function contactFieldsBody(params: BrevoContactFieldParams): Record<string, unknown> {
  return {
    attributes: parseJsonObjectParam(params.attributes, 'attributes'),
    ext_id: params.extId?.trim() || undefined,
    listIds: brevoIdList(params.listIds, 'listIds'),
    emailBlacklisted: toBooleanFromInput(params.emailBlacklisted),
    smsBlacklisted: toBooleanFromInput(params.smsBlacklisted),
    smtpBlacklistSender: brevoList(params.smtpBlacklistSender, 'smtpBlacklistSender'),
    forceMerge: toBooleanFromInput(params.forceMerge),
  }
}

const IDENTIFIER_TYPES = new Set([
  'email_id',
  'phone_id',
  'contact_id',
  'ext_id',
  'whatsapp_id',
  'landline_number_id',
])

export function identifierTypeQuery(value: string | undefined): string | undefined {
  const type = value?.trim()
  if (!type) return undefined
  if (!IDENTIFIER_TYPES.has(type)) {
    throw new Error(
      'identifierType must be email_id, phone_id, contact_id, ext_id, whatsapp_id or landline_number_id'
    )
  }
  return type
}
