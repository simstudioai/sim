import { createLogger } from '@sim/logger'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  handleZendeskError,
  ORGANIZATION_OUTPUT_PROPERTIES,
  ZENDESK_CREDENTIAL_PARAMS,
  zendeskAuthorization,
} from '@/tools/zendesk/types'

const logger = createLogger('ZendeskUpdateOrganization')

export interface ZendeskUpdateOrganizationParams {
  email: string
  apiToken: string
  subdomain: string
  organizationId: string
  name?: string
  domainNames?: string
  details?: string
  notes?: string
  tags?: string
  customFields?: string
}

export interface ZendeskUpdateOrganizationResponse {
  success: boolean
  output: {
    organization: any
    organization_id: number
    success: boolean
  }
}

export const zendeskUpdateOrganizationTool: ToolConfig<
  ZendeskUpdateOrganizationParams,
  ZendeskUpdateOrganizationResponse
> = {
  id: 'zendesk_update_organization',
  name: 'Update Organization in Zendesk',
  description: 'Update an existing organization in Zendesk',
  version: '1.0.0',
  effect: 'write',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_CREDENTIAL_PARAMS,
    email: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Zendesk email address',
    },
    apiToken: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Zendesk API token',
    },
    subdomain: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Zendesk subdomain',
    },
    organizationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Organization ID to update as a numeric string (e.g., "12345")',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New organization name (e.g., "Acme Corporation")',
    },
    domainNames: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated domain names that replace all existing ones (e.g., "acme.com, acme.org")',
    },
    details: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Organization details text',
    },
    notes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Organization notes text',
    },
    tags: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated tags (e.g., "enterprise, priority")',
    },
    customFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom fields as JSON object (e.g., {"field_id": "value"})',
    },
  },

  request: {
    url: (params) =>
      buildZendeskUrl(
        params.subdomain,
        `/organizations/${safeUrlPathSegment(params.organizationId, 'organizationId')}`
      ),
    method: 'PUT',
    headers: (params) => ({
      Authorization: zendeskAuthorization(params),
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const organization: any = {}

      if (params.name) organization.name = params.name
      if (params.domainNames)
        organization.domain_names = params.domainNames.split(',').map((d) => d.trim())
      if (params.details) organization.details = params.details
      if (params.notes) organization.notes = params.notes
      if (params.tags) organization.tags = params.tags.split(',').map((t) => t.trim())

      if (params.customFields) {
        try {
          const customFields = JSON.parse(params.customFields)
          organization.organization_fields = customFields
        } catch (error) {
          logger.warn('Failed to parse custom fields', { error })
        }
      }

      return { organization }
    },
  },

  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const data = await response.json()
      handleZendeskError(data, response.status, 'update_organization')
    }

    const data = await response.json()

    return {
      success: true,
      output: {
        organization: data.organization,
        organization_id: data.organization?.id,
        success: true,
      },
    }
  },

  outputs: {
    organization: {
      type: 'object',
      description: 'Updated organization object',
      properties: ORGANIZATION_OUTPUT_PROPERTIES,
    },
    organization_id: { type: 'number', description: 'The updated organization ID' },
  },
}
