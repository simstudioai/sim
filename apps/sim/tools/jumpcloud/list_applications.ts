import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudListApplicationsParams,
  JumpCloudListApplicationsResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_APPLICATION_PROPERTIES,
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudV1Url,
  mapJumpCloudApplication,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

/** JumpCloud documents no default page size for applications, so the advertised one is sent. */
const DEFAULT_LIMIT = 10

export const jumpcloudListApplicationsTool: ToolConfig<
  JumpCloudListApplicationsParams,
  JumpCloudListApplicationsResponse
> = {
  id: 'jumpcloud_list_applications',
  name: 'JumpCloud List Applications',
  description:
    'List the SSO applications set up in JumpCloud, optionally filtered, to find an application ID.',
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
        'Filter as field:$operator:value, with the $ before the operator, such as displayLabel:$eq:Slack. Values are case sensitive',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) => {
      const { limit = DEFAULT_LIMIT, skip } = jumpcloudPageQuery(params)
      return jumpcloudV1Url(params, '/applications', { filter: params.filter?.trim(), limit, skip })
    },
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        applications: toArray(data.results).map(mapJumpCloudApplication),
        totalCount: toNumberOrNull(data.totalCount),
      },
    }
  },
  outputs: {
    applications: {
      type: 'array',
      description: 'Applications on this page',
      items: { type: 'json', properties: JUMPCLOUD_APPLICATION_PROPERTIES },
    },
    totalCount: { type: 'number', description: 'Total number of applications', nullable: true },
  },
}
