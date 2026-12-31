import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudSearchDevicesResponse, JumpCloudSearchParams } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_PROPERTIES,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudSearchBody,
  jumpcloudV1Url,
  mapJumpCloudDevice,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

export const jumpcloudSearchDevicesTool: ToolConfig<
  JumpCloudSearchParams,
  JumpCloudSearchDevicesResponse
> = {
  id: 'jumpcloud_search_devices',
  name: 'JumpCloud Search Devices',
  description:
    'Find JumpCloud devices (systems) by partial text, such as part of a hostname, and/or an exact-match filter. Returns one page; use skip to read the next.',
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
      description: 'Text to match partially, such as part of a hostname',
    },
    searchFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated fields the search term is matched against. Defaults to hostname,displayName',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Exact-match filter as JSON, such as {"os":"Ubuntu"} or {"or":[{"hostname":"laptop-1"},{"hostname":"laptop-2"}]}',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) => jumpcloudV1Url(params, '/search/systems', jumpcloudPageQuery(params)),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => jumpcloudSearchBody(params, ['hostname', 'displayName']),
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        devices: toArray(data.results).map(mapJumpCloudDevice),
        totalCount: toNumberOrNull(data.totalCount),
      },
    }
  },
  outputs: {
    devices: {
      type: 'array',
      description: 'Devices on this page',
      items: { type: 'json', properties: JUMPCLOUD_DEVICE_PROPERTIES },
    },
    totalCount: {
      type: 'number',
      description: 'Total devices matching the search',
      nullable: true,
    },
  },
}
