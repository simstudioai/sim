import { isRecordLike } from '@sim/utils/object'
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
import type { OutputProperty, ToolConfig } from '@/tools/types'

/** One platform's versions: none when Jamf leaves the platform out, refused when not all text. */
function versions(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || !value.every((version) => typeof version === 'string')) {
    throw new Error('Jamf Pro returned an unexpected response')
  }
  return value
}

function versionsOutput(description: string): OutputProperty {
  return {
    type: 'array',
    description,
    items: { type: 'string', description: 'Version, such as 15.2' },
  }
}

/** @see https://developer.jamf.com/jamf-pro/reference/get_v1-managed-software-updates-available-updates */
export const jamfGetAvailableOsUpdatesTool: ToolConfig<
  JamfGetAvailableOsUpdatesParams,
  JamfGetAvailableOsUpdatesResponse
> = {
  id: 'jamf_get_available_os_updates',
  name: 'Jamf Get Available OS Updates',
  description:
    'List the macOS, iOS and iPadOS, tvOS, and visionOS versions Jamf Pro can offer now. This is fleet-wide: whether a given device can take a version depends on its model',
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
    const updates = (await readJamfRecord(response)).availableUpdates
    if (!isRecordLike(updates)) throw new Error('Jamf Pro returned an unexpected response')
    return {
      success: true,
      output: {
        macOSVersions: versions(updates.macOS),
        iOSVersions: versions(updates.iOS),
        tvOSVersions: versions(updates.tvOS),
        visionOSVersions: versions(updates.visionOS),
      },
    }
  },
  outputs: {
    macOSVersions: versionsOutput('macOS versions available to install'),
    iOSVersions: versionsOutput('iOS and iPadOS versions available to install'),
    tvOSVersions: versionsOutput('tvOS versions available to install'),
    visionOSVersions: versionsOutput('visionOS versions available to install'),
  },
}
