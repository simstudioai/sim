import { ErrorExtractorId } from '@/tools/error-extractors'
import { stagingTableParam } from '@/tools/servicenow/import_set_insert'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowImportSetInsertMultipleParams,
  ServiceNowImportSetInsertMultipleResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  isRecord,
  normalizeInstanceUrl,
  parseJsonParam,
  parseServiceNowResponse,
  readString,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const importSetInsertMultipleTool: ToolConfig<
  ServiceNowImportSetInsertMultipleParams,
  ServiceNowImportSetInsertMultipleResponse
> = {
  id: 'servicenow_import_set_insert_multiple',
  name: 'ServiceNow Import Set Insert Multiple',
  description:
    'Insert many rows into an import set staging table in one request. The transform runs in the background by default, so this returns the import set ids rather than results.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    ...stagingTableParam,
    rows: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of rows, each an object of staging columns to values. By default the keys are column labels; an admin can switch the mapping to column names.',
    },
    multiImportSetId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'sys_id of a multi import set to add this import to, instead of a new one',
    },
    runAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'sys_id of an import set to wait for before this one runs. Only for background transforms.',
    },
  },

  request: {
    url: (params) => {
      const searchParams = new URLSearchParams()
      if (params.multiImportSetId?.trim()) {
        searchParams.append('multi_import_set_id', params.multiImportSetId.trim())
      }
      if (params.runAfter?.trim()) searchParams.append('run_after', params.runAfter.trim())
      return withQueryString(
        `${normalizeInstanceUrl(params.instanceUrl)}/api/now/import/${safeUrlPathSegment(params.stagingTableName, 'stagingTableName')}/insertMultiple`,
        searchParams
      )
    },
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const rows = parseJsonParam(params.rows, 'rows')
      if (!Array.isArray(rows) || rows.length === 0 || !rows.every(isRecord)) {
        throw new Error('rows must be a non-empty JSON array of objects')
      }
      return { records: rows }
    },
  },

  transformResponse: async (response: Response) => {
    const data = (await parseServiceNowResponse(response)) as Record<string, unknown>
    return {
      success: true,
      output: {
        importSetId: readString(data, 'import_set_id'),
        multiImportSetId: readString(data, 'multi_import_set_id'),
      },
    }
  },

  outputs: {
    importSetId: { type: 'string', description: 'sys_id of the new import set' },
    multiImportSetId: { type: 'string', description: 'sys_id of the multi import set it joined' },
  },
}
