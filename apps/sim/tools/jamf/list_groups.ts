import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListGroupsParams, JamfListGroupsResponse } from '@/tools/jamf/types'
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

export const jamfListGroupsTool: ToolConfig<JamfListGroupsParams, JamfListGroupsResponse> = {
  id: 'jamf_list_groups',
  name: 'Jamf List Groups',
  description: 'List the computer and mobile device groups in Jamf Pro, both smart and static',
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
      description: 'RSQL filter, for example groupName=="Engineering*";isSmart==false',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as field:asc or field:desc, comma-separated, for example groupName:asc',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v2/groups', {
        filter: jamfText(params.filter),
        sort: jamfText(params.sort),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return { success: true, output: { groups: results, totalCount } }
  },
  outputs: {
    groups: {
      type: 'array',
      description: 'Groups on this page',
      items: {
        type: 'object',
        properties: {
          groupPlatformId: { type: 'string', description: 'Platform UUID' },
          groupJamfProId: {
            type: 'string',
            description: 'Jamf Pro group ID, used by the group member operations',
          },
          groupName: { type: 'string', description: 'Name' },
          groupDescription: { type: 'string', description: 'Description', optional: true },
          groupType: { type: 'string', description: 'COMPUTER or MOBILE' },
          smart: { type: 'boolean', description: 'Whether membership is calculated' },
          membershipCount: { type: 'number', description: 'Number of members' },
        },
        open: true,
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
