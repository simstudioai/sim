import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfGetAvailableOsUpdatesParams,
  JamfGetAvailableOsUpdatesResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfGetAvailableOsUpdatesTool: ToolConfig<
  JamfGetAvailableOsUpdatesParams,
  JamfGetAvailableOsUpdatesResponse
> = {
  id: 'jamf_get_available_os_updates',
  name: 'Jamf Get Available OS Updates',
  description:
    'List the macOS versions Jamf Pro can offer now. This is fleet-wide: whether a given Mac can take a version depends on its model',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: { ...jamfAuthParams },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v1/managed-software-updates/available-updates'),
  },
  transformResponse: async (response) => {
    const { macOS } = toRecord((await readJamfRecord(response)).availableUpdates)
    if (
      !Array.isArray(macOS) ||
      !macOS.every((version): version is string => typeof version === 'string')
    ) {
      throw new Error('Jamf Pro returned an unexpected response')
    }
    return { success: true, output: { macOSVersions: macOS } }
  },
  outputs: {
    macOSVersions: {
      type: 'array',
      description: 'macOS versions available to install',
      items: { type: 'string', description: 'Version, such as 15.2' },
    },
  },
}
