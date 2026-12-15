import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListMdmCommandsParams, JamfListMdmCommandsResponse } from '@/tools/jamf/types'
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

function requireFilter(value: unknown): string {
  const filter = jamfText(value)
  if (!filter) throw new Error('Filter is required: Jamf Pro refuses to list every command')
  return filter
}

export const jamfListMdmCommandsTool: ToolConfig<
  JamfListMdmCommandsParams,
  JamfListMdmCommandsResponse
> = {
  id: 'jamf_list_mdm_commands',
  name: 'Jamf List MDM Commands',
  description: 'Check the status of MDM commands sent to devices',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    filter: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'RSQL filter; Jamf Pro requires one. Fields: uuid, clientManagementId, command, status, clientType, dateSent, validAfter, dateCompleted, profileId, profileIdentifier, active. For example clientManagementId==<management ID>;status==Pending',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as field:asc or field:desc, comma-separated, for example dateSent:desc',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v2/mdm/commands', {
        filter: requireFilter(params.filter),
        sort: jamfText(params.sort),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return { success: true, output: { commands: results, totalCount } }
  },
  outputs: {
    commands: {
      type: 'array',
      description: 'Commands on this page',
      items: {
        type: 'object',
        properties: {
          uuid: { type: 'string', description: 'Command UUID' },
          commandType: { type: 'string', description: 'Command type' },
          commandState: {
            type: 'string',
            description: 'PENDING, ACKNOWLEDGED, NOT_NOW, ERROR, or COMMAND_FORMAT_ERROR',
          },
          dateSent: { type: 'string', description: 'When it was sent' },
          dateCompleted: { type: 'string', description: 'When it finished', optional: true },
          client: {
            type: 'object',
            description: 'Target device: managementId and clientType',
            open: true,
          },
          commandError: {
            type: 'object',
            description: 'Error code and description',
            open: true,
            optional: true,
          },
        },
        open: true,
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
