import { toRecord } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  buildZendeskUrl,
  parseZendeskBoolean,
  parseZendeskFields,
  readZendeskJson,
  USER_OUTPUT_PROPERTIES,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  zendeskJsonHeaders,
} from '@/tools/zendesk/types'

interface ZendeskCreateOrUpdateUserParams extends ZendeskAccountParams {
  name: string
  userEmail?: string
  externalId?: string
  phone?: string
  organizationId?: string
  skipVerifyEmail?: boolean | string
  customFields?: string
}

interface ZendeskCreateOrUpdateUserResponse {
  success: boolean
  output: { user: Record<string, unknown>; user_id: number | null; success: boolean }
}

/** @see https://developer.zendesk.com/api-reference/ticketing/users/users/#create-or-update-user */
export const zendeskCreateOrUpdateUserTool: ToolConfig<
  ZendeskCreateOrUpdateUserParams,
  ZendeskCreateOrUpdateUserResponse
> = {
  id: 'zendesk_create_or_update_user',
  name: 'Create or Update User in Zendesk',
  description:
    'Create a user, or update the one that already has the same email or external ID. New users are end users. Requires an admin, or an agent whose custom role can manage users',
  version: '1.0.0',
  effect: 'write',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User full name (e.g., "John Smith")',
    },
    userEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Email address that identifies the user. Required unless externalId is set. On an existing user, a new address is added as a secondary email and the primary email stays the same',
    },
    externalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID from your system that identifies the user. Required unless userEmail is set',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User phone number (e.g., "+1-555-123-4567")',
    },
    organizationId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Organization ID as a numeric string (e.g., "67890")',
    },
    skipVerifyEmail: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Set to true to create the user without sending a verification email',
    },
    customFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Custom user fields as JSON object, keyed by field key (e.g., {"plan": "enterprise"})',
    },
  },

  request: {
    url: (params) => buildZendeskUrl(params.subdomain, '/users/create_or_update'),
    method: 'POST',
    headers: zendeskJsonHeaders,
    body: (params) => {
      if (!params.userEmail && !params.externalId) {
        throw new Error('userEmail or externalId is required')
      }
      const user: Record<string, unknown> = { name: params.name }
      if (params.userEmail) user.email = params.userEmail
      if (params.externalId) user.external_id = params.externalId
      if (params.phone) user.phone = params.phone
      if (params.organizationId) user.organization_id = params.organizationId
      if (parseZendeskBoolean(params.skipVerifyEmail, 'skipVerifyEmail'))
        user.skip_verify_email = true
      if (params.customFields) user.user_fields = parseZendeskFields(params.customFields)
      return { user }
    },
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response)
    const user = toRecord(data.user)
    return {
      success: true,
      output: { user, user_id: typeof user.id === 'number' ? user.id : null, success: true },
    }
  },

  outputs: {
    user: {
      type: 'object',
      description: 'Created or updated user object',
      properties: USER_OUTPUT_PROPERTIES,
    },
    user_id: { type: 'number', description: 'The user ID', optional: true },
  },
}
