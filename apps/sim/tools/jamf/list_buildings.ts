import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListBuildingsParams, JamfListBuildingsResponse } from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfText,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developer.jamf.com/jamf-pro/reference/get_v1-buildings */
export const jamfListBuildingsTool: ToolConfig<JamfListBuildingsParams, JamfListBuildingsResponse> =
  {
    id: 'jamf_list_buildings',
    name: 'Jamf List Buildings',
    description: 'List the buildings in Jamf Pro, to find the building ID a device update takes',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.JAMF_ERRORS,
    oauth: jamfOAuth,
    params: {
      ...jamfAuthParams,
      filter: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'RSQL filter on name, streetAddress1, streetAddress2, city, stateProvince, zipPostalCode, or country, for example city=="Chicago"',
      },
      sort: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Sort as field:asc or field:desc, comma-separated, for example name:asc',
      },
      ...jamfPageParams,
    },
    request: {
      ...jamfReadRequest,
      method: 'GET',
      url: (params) =>
        jamfUrl(params.instanceUrl, 'api', '/v1/buildings', {
          filter: jamfText(params.filter),
          sort: jamfText(params.sort),
          ...jamfPage(params),
        }),
    },
    transformResponse: async (response) => {
      const { results, totalCount } = await readJamfPage(response)
      return {
        success: true,
        output: {
          buildings: results.map((building) => ({
            id: toStringOrNull(building.id),
            name: toStringOrNull(building.name),
            streetAddress1: toStringOrNull(building.streetAddress1),
            streetAddress2: toStringOrNull(building.streetAddress2),
            city: toStringOrNull(building.city),
            stateProvince: toStringOrNull(building.stateProvince),
            zipPostalCode: toStringOrNull(building.zipPostalCode),
            country: toStringOrNull(building.country),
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
            id: { type: 'string', description: 'Building ID', nullable: true },
            name: { type: 'string', description: 'Building name', nullable: true },
            streetAddress1: { type: 'string', description: 'Street address', nullable: true },
            streetAddress2: {
              type: 'string',
              description: 'Street address line 2',
              nullable: true,
            },
            city: { type: 'string', description: 'City', nullable: true },
            stateProvince: { type: 'string', description: 'State or province', nullable: true },
            zipPostalCode: { type: 'string', description: 'ZIP or postal code', nullable: true },
            country: { type: 'string', description: 'Country', nullable: true },
          },
        },
      },
      totalCount: JAMF_TOTAL_OUTPUT,
    },
  }
