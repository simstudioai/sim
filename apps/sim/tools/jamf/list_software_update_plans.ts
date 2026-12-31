import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfListSoftwareUpdatePlansParams,
  JamfListSoftwareUpdatePlansResponse,
} from '@/tools/jamf/types'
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

export const jamfListSoftwareUpdatePlansTool: ToolConfig<
  JamfListSoftwareUpdatePlansParams,
  JamfListSoftwareUpdatePlansResponse
> = {
  id: 'jamf_list_software_update_plans',
  name: 'Jamf List Software Update Plans',
  description: 'List OS update plans and how far each has got',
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
      description: 'RSQL filter, for example device.deviceId=="12";device.objectType=="COMPUTER"',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as field:asc or field:desc, comma-separated, for example planUuid:asc',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v1/managed-software-updates/plans', {
        filter: jamfText(params.filter),
        sort: jamfText(params.sort),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return { success: true, output: { plans: results, totalCount } }
  },
  outputs: {
    plans: {
      type: 'array',
      description: 'Plans on this page',
      items: {
        type: 'object',
        properties: {
          planUuid: { type: 'string', description: 'Plan UUID' },
          device: {
            type: 'object',
            description: 'Target device: deviceId and objectType',
            open: true,
          },
          updateAction: { type: 'string', description: 'Update action' },
          versionType: { type: 'string', description: 'Version type' },
          specificVersion: {
            type: 'string',
            description: 'Target version, for a SPECIFIC_VERSION plan',
            optional: true,
          },
          maxDeferrals: { type: 'number', description: 'Allowed deferrals' },
          status: { type: 'object', description: 'Plan state and errorReasons', open: true },
        },
        open: true,
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
