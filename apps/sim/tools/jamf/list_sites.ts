import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListSitesParams, JamfListSitesResponse } from '@/tools/jamf/types'
import { jamfAuthParams, jamfOAuth, jamfReadRequest, jamfUrl } from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developer.jamf.com/jamf-pro/reference/get_v1-sites */
export const jamfListSitesTool: ToolConfig<JamfListSitesParams, JamfListSitesResponse> = {
  id: 'jamf_list_sites',
  name: 'Jamf List Sites',
  description: 'List the sites in Jamf Pro, to find the site ID a device update takes',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) => jamfUrl(params.instanceUrl, 'api', '/v1/sites'),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    if (!Array.isArray(body)) throw new Error('Jamf Pro returned an unexpected response')
    return {
      success: true,
      output: {
        sites: body.map(toRecord).map((site) => ({
          id: toStringOrNull(site.id),
          name: toStringOrNull(site.name),
        })),
      },
    }
  },
  outputs: {
    sites: {
      type: 'array',
      description: 'Sites',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Site ID', nullable: true },
          name: { type: 'string', description: 'Site name', nullable: true },
        },
      },
    },
  },
}
