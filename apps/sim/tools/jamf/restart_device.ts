import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfRestartDeviceParams, JamfRestartDeviceResponse } from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_ID_OUTPUT,
  jamfAuthParams,
  jamfMdmCommand,
  jamfOAuth,
  jamfUrl,
  jamfWriteRequest,
  readJamfMdmCommand,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfRestartDeviceTool: ToolConfig<JamfRestartDeviceParams, JamfRestartDeviceResponse> =
  {
    id: 'jamf_restart_device',
    name: 'Jamf Restart Device',
    description: 'Restart one device',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.JAMF_ERRORS,
    oauth: jamfOAuth,
    params: {
      ...jamfAuthParams,
      managementId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Management ID (a UUID) from the device record',
      },
      notifyUser: {
        type: 'boolean',
        required: false,
        visibility: 'user-only',
        description: 'Ask the person at a Mac to restart instead of restarting at once',
      },
    },
    request: {
      ...jamfWriteRequest,
      method: 'POST',
      url: (params) => jamfUrl(params.instanceUrl, 'api', '/v2/mdm/commands'),
      body: (params) =>
        jamfMdmCommand(params.managementId, 'RESTART_DEVICE', { notifyUser: params.notifyUser }),
    },
    transformResponse: async (response) => {
      return { success: true, output: await readJamfMdmCommand(response) }
    },
    outputs: {
      accepted: JAMF_ACCEPTED_OUTPUT,
      commandId: JAMF_COMMAND_ID_OUTPUT,
    },
  }
