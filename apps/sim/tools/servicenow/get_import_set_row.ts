import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  importSetOutputs,
  stagingTableParam,
  transformImportSetResponse,
} from '@/tools/servicenow/import_set_insert'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowGetImportSetRowParams,
  ServiceNowImportSetResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders, normalizeInstanceUrl } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getImportSetRowTool: ToolConfig<
  ServiceNowGetImportSetRowParams,
  ServiceNowImportSetResponse
> = {
  id: 'servicenow_get_import_set_row',
  name: 'Get ServiceNow Import Set Row',
  description:
    'Read a staging row and what its transform did. Import set tables are cleaned up on a schedule, so an old row can be gone.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    ...stagingTableParam,
    sysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the staging row',
    },
  },

  request: {
    url: (params) =>
      `${normalizeInstanceUrl(params.instanceUrl)}/api/now/import/${safeUrlPathSegment(params.stagingTableName, 'stagingTableName')}/${safeUrlPathSegment(params.sysId, 'sysId')}`,
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: transformImportSetResponse,

  outputs: importSetOutputs,
}
