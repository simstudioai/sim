import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudCommandResultResponse,
  JumpCloudGetCommandResultParams,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_COMMAND_RESULT_PROPERTIES,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudV1Url,
  mapJumpCloudCommandResult,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudGetCommandResultTool: ToolConfig<
  JumpCloudGetCommandResultParams,
  JumpCloudCommandResultResponse
> = {
  id: 'jumpcloud_get_command_result',
  name: 'JumpCloud Get Command Result',
  description:
    'Read one result of a command run on a JumpCloud device, with its full output, error output, and exit code.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    commandResultId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Command result ID, as returned by Search Command Results',
    },
  },
  request: {
    url: (params) =>
      jumpcloudV1Url(
        params,
        `/commandresults/${safeUrlPathSegment(params.commandResultId, 'commandResultId')}`
      ),
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { result: mapJumpCloudCommandResult(await response.json()) },
  }),
  outputs: {
    result: {
      type: 'json',
      description: 'The command result',
      properties: JUMPCLOUD_COMMAND_RESULT_PROPERTIES,
    },
  },
}
