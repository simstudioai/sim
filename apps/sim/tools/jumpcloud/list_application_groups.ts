import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudApplicationIdPageParams,
  JumpCloudGraphListResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_APPLICATION_ID_PARAM,
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_GRAPH_LIST_OUTPUTS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudV2Url,
  readJumpCloudGraphList,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudListApplicationGroupsTool: ToolConfig<
  JumpCloudApplicationIdPageParams,
  JumpCloudGraphListResponse
> = {
  id: 'jumpcloud_list_application_groups',
  name: 'JumpCloud List Application Groups',
  description:
    'List the user groups with access to a JumpCloud application, directly or through another association; a path with a single hop is direct. Returns group IDs; find names with List User Groups.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    applicationId: JUMPCLOUD_APPLICATION_ID_PARAM,
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(
        params,
        `/applications/${safeUrlPathSegment(params.applicationId, 'applicationId')}/usergroups`,
        jumpcloudPageQuery(params)
      ),
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: readJumpCloudGraphList,
  outputs: JUMPCLOUD_GRAPH_LIST_OUTPUTS,
}
