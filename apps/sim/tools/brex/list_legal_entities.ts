import type { BrexListLegalEntitiesResponse, BrexPaginationParams } from '@/tools/brex/types'
import { BREX_ADDRESS_PROPERTIES } from '@/tools/brex/types'
import {
  appendBrexPagination,
  BREX_API_BASE,
  buildBrexHeaders,
  parseBrexJson,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const brexListLegalEntitiesTool: ToolConfig<
  BrexPaginationParams,
  BrexListLegalEntitiesResponse
> = {
  id: 'brex_list_legal_entities',
  name: 'Brex List Legal Entities',
  description: 'List the legal entities in the Brex account',
  version: '1.0.0',
  effect: 'read',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor from a previous response',
    },
    limit: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of legal entities to return (default 100, max 1000)',
    },
  },

  request: {
    url: (params) => {
      const query = new URLSearchParams()
      appendBrexPagination(query, params)
      const queryString = query.toString()
      return queryString
        ? `${BREX_API_BASE}/v2/legal_entities?${queryString}`
        : `${BREX_API_BASE}/v2/legal_entities`
    },
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return {
      success: true,
      output: {
        items: data.items ?? [],
        nextCursor: data.next_cursor ?? null,
      },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Legal entities in the Brex account',
      items: {
        type: 'json',
        properties: {
          id: { type: 'string', description: 'Unique legal entity ID' },
          displayName: { type: 'string', description: 'Display name of the legal entity' },
          billingAddress: {
            type: 'json',
            description: 'Billing address, also used for cards issued to its users',
            properties: BREX_ADDRESS_PROPERTIES,
          },
          createdAt: { type: 'string', description: 'Creation timestamp (UTC)' },
          status: {
            type: 'string',
            description:
              'Verification status (UNSUBMITTED, UNVERIFIED, IN_PROGRESS, VERIFIED, REJECTED)',
          },
          isDefault: {
            type: 'boolean',
            description: 'Whether this is the default legal entity of the account',
            optional: true,
          },
        },
      },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for fetching the next page of results',
      optional: true,
    },
  },
}
