import type { BrexListUsersParams, BrexListUsersResponse } from '@/tools/brex/types'
import { BREX_USER_PROPERTIES } from '@/tools/brex/types'
import {
  appendBrexArrayParam,
  appendBrexPagination,
  BREX_API_BASE,
  buildBrexHeaders,
  parseBrexJson,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const brexListUsersTool: ToolConfig<BrexListUsersParams, BrexListUsersResponse> = {
  id: 'brex_list_users',
  name: 'Brex List Users',
  description:
    'List users in the Brex account, optionally filtered by name, status, department, location, or manager, or looked up by exact email',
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
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Look up a single user by exact email address (cannot be combined with the other filters)',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Fuzzy, case-insensitive match against the user's first name, last name, and email",
    },
    statuses: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated user statuses to filter by: INVITED, ACTIVE, DISABLED, PENDING_ACTIVATION, INACTIVE, ARCHIVED (archived users are excluded unless requested)',
    },
    departmentIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated department IDs to filter by',
    },
    locationIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated location IDs to filter by',
    },
    managerIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated manager user IDs to filter by',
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
      description: 'Number of users to return (default 100, max 1000)',
    },
  },

  request: {
    url: (params) => {
      const query = new URLSearchParams()
      const hasFilters = [
        params.name,
        params.statuses,
        params.departmentIds,
        params.locationIds,
        params.managerIds,
      ].some((value) => value?.trim())
      if (params.email?.trim() && hasFilters) {
        throw new Error('Brex looks up a user by email alone: clear the other filters or the email')
      }
      if (params.email) query.append('email', params.email.trim())
      if (params.name) query.append('name', params.name.trim())
      appendBrexArrayParam(query, 'status[]', params.statuses)
      appendBrexArrayParam(query, 'department_id[]', params.departmentIds)
      appendBrexArrayParam(query, 'location_id[]', params.locationIds)
      appendBrexArrayParam(query, 'manager_id[]', params.managerIds)
      appendBrexPagination(query, params)
      const queryString = query.toString()
      return queryString ? `${BREX_API_BASE}/v2/users?${queryString}` : `${BREX_API_BASE}/v2/users`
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
      description: 'Users in the Brex account',
      items: { type: 'json', properties: BREX_USER_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for fetching the next page of results',
      optional: true,
    },
  },
}
