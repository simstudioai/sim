import { toBooleanFromInput } from '@sim/utils/coerce'
import type { MailchimpAudience } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export interface MailchimpCreateAudienceParams {
  apiKey: string
  audienceName: string
  contact: string
  permissionReminder: string
  campaignDefaults: string
  emailTypeOption?: string | boolean | null
  doubleOptin?: boolean | string
}

export interface MailchimpCreateAudienceResponse {
  success: boolean
  output: {
    list: MailchimpAudience
    list_id: string
    success: boolean
  }
}

/** Mailchimp requires `email_type_option` on create; an unset value keeps the default of true. */
function resolveEmailTypeOption(value: MailchimpCreateAudienceParams['emailTypeOption']): boolean {
  if (value === undefined || value === null || String(value).trim() === '') return true
  const parsed = toBooleanFromInput(value)
  if (parsed === undefined) throw new Error('emailTypeOption must be "true" or "false"')
  return parsed
}

export const mailchimpCreateAudienceTool: ToolConfig<
  MailchimpCreateAudienceParams,
  MailchimpCreateAudienceResponse
> = {
  id: 'mailchimp_create_audience',
  name: 'Create Audience in Mailchimp',
  description: 'Create a new audience (list) in Mailchimp',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    audienceName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the audience/list (e.g., "Newsletter Subscribers")',
    },
    contact: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON object of contact information (e.g., {"company": "Acme", "address1": "123 Main St", "city": "NYC", "state": "NY", "zip": "10001", "country": "US"})',
    },
    permissionReminder: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Permission reminder text shown to subscribers (e.g., "You signed up for updates on our website")',
    },
    campaignDefaults: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON object of default campaign settings (e.g., {"from_name": "Acme", "from_email": "news@acme.com", "subject": "", "language": "en"})',
    },
    emailTypeOption: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Support multiple email formats: "true" or "false" (default "true")',
    },
    doubleOptin: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Require new subscribers who join through a signup form to confirm by email (default false)',
    },
  },

  request: {
    url: (params) => buildMailchimpUrl(params.apiKey, '/lists'),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {
        name: params.audienceName,
        permission_reminder: params.permissionReminder,
        email_type_option: resolveEmailTypeOption(params.emailTypeOption),
      }

      const contact = parseJsonObjectParam(params.contact, 'Contact')
      if (contact) body.contact = contact
      const campaignDefaults = parseJsonObjectParam(params.campaignDefaults, 'Campaign defaults')
      if (campaignDefaults) body.campaign_defaults = campaignDefaults
      const doubleOptin = toBooleanFromInput(params.doubleOptin)
      if (doubleOptin !== undefined) body.double_optin = doubleOptin

      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        list: data,
        list_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Created audience data',
      properties: {
        list: { type: 'json', description: 'Created audience/list object' },
        list_id: { type: 'string', description: 'Created audience/list ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
