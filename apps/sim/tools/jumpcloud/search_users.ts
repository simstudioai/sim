import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudSearchParams, JumpCloudSearchUsersResponse } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_PROPERTIES,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudSearchBody,
  jumpcloudV1Url,
  mapJumpCloudUser,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

export const jumpcloudSearchUsersTool: ToolConfig<
  JumpCloudSearchParams,
  JumpCloudSearchUsersResponse
> = {
  id: 'jumpcloud_search_users',
  name: 'JumpCloud Search Users',
  description:
    'Find JumpCloud users by partial text (such as part of an email or username) and/or an exact-match filter. Returns one page; use skip to read the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    searchTerm: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text to match partially, such as "@example.com" or "jdoe"',
    },
    searchFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated fields the search term is matched against. Defaults to email,username',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Exact-match filter as JSON, such as {"department":"IT"} or {"or":[{"department":"IT"},{"department":"Sales"}]}',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) => jumpcloudV1Url(params, '/search/systemusers', jumpcloudPageQuery(params)),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => jumpcloudSearchBody(params, ['email', 'username']),
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        users: toArray(data.results).map(mapJumpCloudUser),
        totalCount: toNumberOrNull(data.totalCount),
      },
    }
  },
  outputs: {
    users: {
      type: 'array',
      description: 'Users on this page',
      items: { type: 'json', properties: JUMPCLOUD_USER_PROPERTIES },
    },
    totalCount: {
      type: 'number',
      description: 'Total users matching the search',
      nullable: true,
    },
  },
}
