import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListBuildingsParams, JamfListBuildingsResponse } from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfIdText,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfListBuildingsTool: ToolConfig<JamfListBuildingsParams, JamfListBuildingsResponse> =
  {
    id: 'jamf_list_buildings',
    name: 'Jamf List Buildings',
    description:
      'List buildings, to name the building IDs in computer inventory. Read them once per run',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.JAMF_ERRORS,
    oauth: jamfOAuth,
    params: { ...jamfAuthParams, ...jamfPageParams },
    request: {
      ...jamfReadRequest,
      method: 'GET',
      url: (params) => jamfUrl(params.instanceUrl, 'api', '/v1/buildings', jamfPage(params)),
    },
    transformResponse: async (response) => {
      const { results, totalCount } = await readJamfPage(response)
      return {
        success: true,
        output: {
          buildings: results.map((entry) => ({
            id: jamfIdText(entry.id),
            name: toStringOrNull(entry.name),
            streetAddress1: toStringOrNull(entry.streetAddress1),
            streetAddress2: toStringOrNull(entry.streetAddress2),
            city: toStringOrNull(entry.city),
            stateProvince: toStringOrNull(entry.stateProvince),
            zipPostalCode: toStringOrNull(entry.zipPostalCode),
            country: toStringOrNull(entry.country),
          })),
          totalCount,
        },
      }
    },
    outputs: {
      buildings: {
        type: 'array',
        description: 'Buildings on this page',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Building ID' },
            name: { type: 'string', description: 'Name' },
            streetAddress1: { type: 'string', description: 'Street address' },
            streetAddress2: { type: 'string', description: 'Second address line' },
            city: { type: 'string', description: 'City' },
            stateProvince: { type: 'string', description: 'State or province' },
            zipPostalCode: { type: 'string', description: 'ZIP or postal code' },
            country: { type: 'string', description: 'Country' },
          },
        },
      },
      totalCount: JAMF_TOTAL_OUTPUT,
    },
  }
