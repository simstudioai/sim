import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfSendBlankPushParams, JamfSendBlankPushResponse } from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfList,
  jamfManagementId,
  jamfOAuth,
  jamfUrl,
  jamfWriteRequest,
  readJamfAccepted,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfSendBlankPushTool: ToolConfig<JamfSendBlankPushParams, JamfSendBlankPushResponse> =
  {
    id: 'jamf_send_blank_push',
    name: 'Jamf Send Blank Push',
    description: 'Prompt devices to check in with Jamf Pro for pending work',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.JAMF_ERRORS,
    oauth: jamfOAuth,
    params: {
      ...jamfAuthParams,
      managementIds: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Comma-separated management IDs (UUIDs) from the general section of each device record',
      },
    },
    request: {
      ...jamfWriteRequest,
      method: 'POST',
      url: (params) => jamfUrl(params.instanceUrl, 'api', '/v2/mdm/blank-push'),
      body: (params) => ({
        clientManagementIds: jamfList(params.managementIds, 'Management IDs').map(jamfManagementId),
      }),
    },
    transformResponse: async (response) => {
      const body = await readJamfAccepted(response)
      return {
        success: true,
        output: {
          accepted: true,
          failedIds: Array.isArray(body.errorUuids) ? body.errorUuids : [],
        },
      }
    },
    outputs: {
      accepted: { type: 'boolean', description: 'Jamf Pro sent the push' },
      failedIds: {
        type: 'array',
        description: 'Management IDs Jamf Pro could not push to',
        items: { type: 'string' },
      },
    },
  }
