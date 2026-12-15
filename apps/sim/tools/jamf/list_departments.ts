import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListDepartmentsParams, JamfListDepartmentsResponse } from '@/tools/jamf/types'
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

export const jamfListDepartmentsTool: ToolConfig<
  JamfListDepartmentsParams,
  JamfListDepartmentsResponse
> = {
  id: 'jamf_list_departments',
  name: 'Jamf List Departments',
  description:
    'List departments, to name the department IDs in computer inventory. Read them once per run',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: { ...jamfAuthParams, ...jamfPageParams },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) => jamfUrl(params.instanceUrl, 'api', '/v1/departments', jamfPage(params)),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        departments: results.map((entry) => ({
          id: jamfIdText(entry.id),
          name: toStringOrNull(entry.name),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    departments: {
      type: 'array',
      description: 'Departments on this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Department ID', nullable: true },
          name: { type: 'string', description: 'Name', nullable: true },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
