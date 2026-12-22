import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfRedeployManagementFrameworkParams,
  JamfRedeployManagementFrameworkResponse,
} from '@/tools/jamf/types'
import {
  JAMF_ACCEPTED_OUTPUT,
  JAMF_COMMAND_UUID_OUTPUT,
  jamfAuthParams,
  jamfId,
  jamfOAuth,
  jamfUrl,
  jamfWriteRequest,
  readJamfDeviceAction,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfRedeployManagementFrameworkTool: ToolConfig<
  JamfRedeployManagementFrameworkParams,
  JamfRedeployManagementFrameworkResponse
> = {
  id: 'jamf_redeploy_management_framework',
  name: 'Jamf Redeploy Management Framework',
  description: 'Reinstall the Jamf management framework on a Mac that stopped checking in',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    computerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro computer ID (a number)',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v1/jamf-management-framework/redeploy/${jamfId(params.computerId, 'Computer ID')}`
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: await readJamfDeviceAction(response) }
  },
  outputs: {
    accepted: JAMF_ACCEPTED_OUTPUT,
    commandUuid: JAMF_COMMAND_UUID_OUTPUT,
  },
}
