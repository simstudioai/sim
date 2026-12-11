import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfGetComputerHistoryParams,
  JamfGetComputerHistoryResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfClassicRecord,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

const HISTORY_TYPES = [
  'General',
  'ComputerUsageLogs',
  'Audits',
  'PolicyLogs',
  'Commands',
  'UserLocation',
  'ScreenSharingLogs',
  'MacAppStoreApplications',
]

function historyType(value: unknown): string {
  const type = HISTORY_TYPES.find((known) => known === value)
  if (!type) throw new Error(`History type must be one of: ${HISTORY_TYPES.join(', ')}`)
  return type
}

export const jamfGetComputerHistoryTool: ToolConfig<
  JamfGetComputerHistoryParams,
  JamfGetComputerHistoryResponse
> = {
  id: 'jamf_get_computer_history',
  name: 'Jamf Get Computer History',
  description: 'Read one kind of history for a Mac, such as policy runs or MDM commands',
  version: '1.0.0',
  effect: 'read',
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
    historyType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'History to read: General, ComputerUsageLogs, Audits, PolicyLogs, Commands, UserLocation, ScreenSharingLogs, or MacAppStoreApplications',
    },
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'JSSResource',
        `/computerhistory/id/${jamfId(params.computerId, 'Computer ID')}/subset/${historyType(params.historyType)}`
      ),
  },
  transformResponse: async (response) => {
    const body = await readJamfRecord(response)
    return { success: true, output: { history: jamfClassicRecord(body, 'computer_history') } }
  },
  outputs: {
    history: {
      type: 'json',
      description:
        'The requested history, such as policy_logs (policy_id, policy_name, date_time_utc, status) or commands (completed, pending, failed)',
    },
  },
}
