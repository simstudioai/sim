import type { GetUserParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  scimUserOutputProperties,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getUserTool: InternalToolConfig<GetUserParams, SapConcurResponse> = {
  id: 'sap_concur_get_user',
  name: 'SAP Concur Get User',
  description: 'Get a single user by UUID (GET /profile/identity/v4.1/Users/{id}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User UUID',
    },
    attributes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated SCIM attributes to include in the response',
    },
    excludedAttributes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated SCIM attributes to exclude from the response',
    },
  },
  operation: {
    input: (params) => {
      const query: Record<string, string> = {}
      if (params.attributes?.trim()) query.attributes = params.attributes.trim()
      if (params.excludedAttributes?.trim())
        query.excludedAttributes = params.excludedAttributes.trim()
      return {
        ...baseSapConcurInput(params),
        path: `/profile/identity/v4.1/Users/${safeUrlPathSegment(params.userUuid, 'userUuid')}`,
        method: 'GET',
        ...(Object.keys(query).length > 0 ? { query } : {}),
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'SCIM User identity payload',
      properties: scimUserOutputProperties,
    },
  },
}
