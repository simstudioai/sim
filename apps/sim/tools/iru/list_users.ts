import { toBooleanFromInput } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruListUsersParams, IruListUsersResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  IRU_USER_PROPERTIES,
  iruHeaders,
  iruNextCursor,
  iruUrl,
  iruWholeNumber,
  mapIruUser,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

const MAX_USERS_PER_PAGE = 300

export const iruListUsersTool: ToolConfig<IruListUsersParams, IruListUsersResponse> = {
  id: 'iru_list_users',
  name: 'Iru List Users',
  description:
    'List the users Iru imported from its directory integrations, optionally filtered by email, integration, or archived state.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address, or part of one',
    },
    integrationId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Directory integration UUID',
    },
    archived: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only archived users (true) or only active users (false)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Users per page, 1 to ${MAX_USERS_PER_PAGE} (default 25)`,
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextCursor from the previous page',
    },
  },
  request: {
    url: (params) =>
      iruUrl(params, '/users', {
        email: params.email,
        integration_id: params.integrationId,
        archived: toBooleanFromInput(params.archived),
        sizePerPage: iruWholeNumber(params.limit, 'Limit', 1, MAX_USERS_PER_PAGE),
        cursor: params.cursor,
      }),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    if (!Array.isArray(data.results)) throw new Error('Iru returned an unexpected user list')
    return {
      success: true,
      output: {
        users: data.results.map(mapIruUser),
        nextCursor: iruNextCursor(data.next),
      },
    }
  },
  outputs: {
    users: {
      type: 'array',
      description: 'Users on this page',
      items: { type: 'json', properties: IRU_USER_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page, or null on the last page',
      nullable: true,
    },
  },
}
