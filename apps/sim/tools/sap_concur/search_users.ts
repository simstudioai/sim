import type { SapConcurResponse, SearchUsersParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  scimListResponseOutputProperties,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const searchUsersTool: InternalToolConfig<SearchUsersParams, SapConcurResponse> = {
  id: 'sap_concur_search_users',
  name: 'SAP Concur Search Users',
  description:
    'Search users via SCIM .search endpoint (POST /profile/identity/v4.1/Users/.search).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'SCIM search payload. Required: schemas: ["urn:ietf:params:scim:api:messages:concur:2.0:SearchRequest"] (Concur-specific URN, not the standard SearchRequest URN). Optional: filter, count (1-1000), attributes, excludedAttributes, cursor (the nextCursor value from a prior response). The startIndex request parameter is not supported (responses still return a startIndex value).',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/profile/identity/v4.1/Users/.search`,
      method: 'POST',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'SCIM search ListResponse',
      properties: scimListResponseOutputProperties,
    },
  },
}
