import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudListUserGroupsParams,
  JumpCloudListUserGroupsResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_GROUP_PROPERTIES,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudV2Url,
  mapJumpCloudGroup,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

export const jumpcloudListUserGroupsTool: ToolConfig<
  JumpCloudListUserGroupsParams,
  JumpCloudListUserGroupsResponse
> = {
  id: 'jumpcloud_list_user_groups',
  name: 'JumpCloud List User Groups',
  description:
    'List JumpCloud user groups, optionally filtered, to find the ID of a group by name.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter as field:operator:value with no $ before the operator, such as name:eq:Engineering',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(params, '/usergroups', {
        filter: params.filter?.trim(),
        ...jumpcloudPageQuery(params),
      }),
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => {
    const groups = toArray(await response.json()).map(mapJumpCloudGroup)
    return { success: true, output: { groups, count: groups.length } }
  },
  outputs: {
    groups: {
      type: 'array',
      description: 'User groups on this page',
      items: { type: 'json', properties: JUMPCLOUD_GROUP_PROPERTIES },
    },
    count: {
      type: 'number',
      description: 'Groups on this page; when it equals the limit, read the next page with skip',
    },
  },
}
