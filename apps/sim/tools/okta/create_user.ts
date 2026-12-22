import { createLogger } from '@sim/logger'
import { validateOktaDomain } from '@/lib/core/security/input-validation'
import type { OktaCreateUserParams, OktaCreateUserResponse, OktaUser } from '@/tools/okta/types'
import {
  isOktaFlagEnabled,
  oktaHeaders,
  parseIdList,
  parseOktaProfileAttributes,
  throwOktaError,
} from '@/tools/okta/utils'
import { OKTA_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

const logger = createLogger('OktaCreateUser')

export const oktaCreateUserTool: ToolConfig<OktaCreateUserParams, OktaCreateUserResponse> = {
  id: 'okta_create_user',
  name: 'Create User in Okta',
  description: 'Create a new user in your Okta organization',
  version: '1.0.0',
  effect: 'write',
  oauth: OKTA_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Okta API token for authentication',
    },
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Okta domain (e.g., dev-123456.okta.com)',
    },
    firstName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First name of the user',
    },
    lastName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last name of the user',
    },
    email: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email address of the user',
    },
    login: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Login for the user (defaults to email if not provided)',
    },
    password: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Password for the user (if not set, user will be emailed to set password)',
    },
    mobilePhone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Mobile phone number',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Job title',
    },
    department: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Department',
    },
    profileAttributes: {
      type: 'object',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Any other profile attributes to set, as a JSON object of attribute name to value, including custom attributes your org defines (e.g., {"employeeNumber": "1042", "managerId": "00u1abc", "costCenter": "CC-42"}). The named fields above take precedence over the same key here',
    },
    groupIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated IDs of groups to add the user to when it is created',
    },
    activate: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to activate the user immediately (default: true)',
    },
  },

  request: {
    url: (params) => {
      const domain = validateOktaDomain(params.domain)
      const activate =
        params.activate === undefined || params.activate === null
          ? true
          : isOktaFlagEnabled(params.activate)
      return `https://${domain}/api/v1/users?activate=${activate}`
    },
    method: 'POST',
    headers: (params) => oktaHeaders(params.apiKey),
    body: (params) => {
      const attributes = parseOktaProfileAttributes(params.profileAttributes)
      const profile: Record<string, unknown> = {
        ...attributes,
        firstName: params.firstName,
        lastName: params.lastName,
        email: params.email,
        login: params.login || attributes.login || params.email,
      }

      if (params.mobilePhone) profile.mobilePhone = params.mobilePhone
      if (params.title) profile.title = params.title
      if (params.department) profile.department = params.department

      const body: Record<string, unknown> = { profile }

      const groupIds = parseIdList(params.groupIds)
      if (groupIds.length > 0) body.groupIds = groupIds

      if (params.password) {
        body.credentials = {
          password: { value: params.password },
        }
      }

      return body
    },
  },

  transformResponse: async (response: Response) => {
    if (!response.ok) {
      await throwOktaError(response, logger, 'Failed to create user in Okta')
    }

    const user: OktaUser = await response.json()
    return {
      success: true,
      output: {
        id: user.id,
        status: user.status,
        firstName: user.profile?.firstName ?? null,
        lastName: user.profile?.lastName ?? null,
        email: user.profile?.email ?? null,
        login: user.profile?.login ?? null,
        created: user.created,
        lastUpdated: user.lastUpdated,
        profile: user.profile ?? {},
        success: true,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Created user ID' },
    status: { type: 'string', description: 'User status' },
    firstName: { type: 'string', description: 'First name', optional: true },
    lastName: { type: 'string', description: 'Last name', optional: true },
    email: { type: 'string', description: 'Email address', optional: true },
    login: { type: 'string', description: 'Login', optional: true },
    created: { type: 'string', description: 'Creation timestamp' },
    lastUpdated: { type: 'string', description: 'Last update timestamp' },
    profile: {
      type: 'json',
      description: 'Full user profile, including custom attributes',
    },
    success: { type: 'boolean', description: 'Operation success status' },
  },
}
