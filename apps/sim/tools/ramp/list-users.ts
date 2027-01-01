import type { RampListUsersParams, RampListUsersResponse } from '@/tools/ramp/types'
import { RAMP_USER_PROPERTIES } from '@/tools/ramp/types'
import {
  appendRampPagination,
  appendRampQuery,
  buildRampHeaders,
  getRampPagination,
  parseRampResponse,
  projectUser,
} from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'

export const rampListUsersTool: ToolConfig<RampListUsersParams, RampListUsersResponse> = {
  id: 'ramp_list_users',
  name: 'Ramp List Users',
  description: 'List users in one page in Ramp',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'ramp' },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Ramp OAuth access token',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by email',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter by status: USER_ACTIVE, USER_DRAFT, USER_INACTIVE, or USER_SUSPENDED. Defaults to active and inactive users, but not suspended users',
    },
    department_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by department',
    },
    entity_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by business entity',
    },
    employee_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by employee ID from an external system',
    },
    role: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter by role: AUDITOR, BUSINESS_ADMIN, BUSINESS_BOOKKEEPER, BUSINESS_OWNER, BUSINESS_USER, GUEST_USER, or IT_ADMIN',
    },
    location_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by location',
    },
    start: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Next cursor from the previous response',
    },
    page_size: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 2 to 100 (default 20)',
    },
  },
  request: {
    url: (params) => {
      const query = new URLSearchParams()
      appendRampPagination(query, params)
      appendRampQuery(query, {
        email: params.email,
        status: params.status,
        department_id: params.department_id,
        entity_id: params.entity_id,
        employee_id: params.employee_id,
        role: params.role,
        location_id: params.location_id,
      })
      return `https://api.ramp.com/developer/v1/users?${query}`
    },
    method: 'GET',
    headers: (params) => buildRampHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = await parseRampResponse(response)
    if (!Array.isArray(data.data)) throw new Error('Ramp returned an invalid list response')
    if (data.data.length > 100) throw new Error('Ramp returned more than 100 results in one page')
    return {
      success: true,
      output: { users: data.data.map(projectUser), ...getRampPagination(data) },
    }
  },
  outputs: {
    users: {
      type: 'array',
      description: 'One page of users',
      items: { type: 'object', properties: RAMP_USER_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Pass this cursor as start to fetch the next page',
      nullable: true,
    },
    nextPageUrl: {
      type: 'string',
      description: 'Ramp URL for the next page, or null on the last page',
      nullable: true,
    },
  },
}
