import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListDepartmentsParams, JamfListDepartmentsResponse } from '@/tools/jamf/types'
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

/** @see https://developer.jamf.com/jamf-pro/reference/get_v1-departments */
export const jamfListDepartmentsTool: ToolConfig<
  JamfListDepartmentsParams,
  JamfListDepartmentsResponse
> = {
  id: 'jamf_list_departments',
  name: 'Jamf List Departments',
  description: 'List the departments in Jamf Pro, to find the department ID a device update takes',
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
      description: 'RSQL filter on id or name, for example name=="*Sales*"',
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
      jamfUrl(params.instanceUrl, 'api', '/v1/departments', {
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
        departments: results.map((department) => ({
          id: toStringOrNull(department.id),
          name: toStringOrNull(department.name),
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
          name: { type: 'string', description: 'Department name', nullable: true },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
