import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowImportSetInsertParams,
  ServiceNowImportSetResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
  readString,
  toRecordArray,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The import result both the insert and the read of an import set row answer with. */
export async function transformImportSetResponse(response: Response) {
  const data = (await parseServiceNowResponse(response)) as Record<string, unknown>
  return {
    success: true as const,
    output: {
      importSet: readString(data, 'import_set'),
      stagingTable: readString(data, 'staging_table'),
      results: toRecordArray(data.result).map((item) => ({
        transformMap: readString(item, 'transform_map'),
        table: readString(item, 'table'),
        displayName: readString(item, 'display_name'),
        displayValue: readString(item, 'display_value'),
        recordLink: readString(item, 'record_link'),
        status: readString(item, 'status'),
        sysId: readString(item, 'sys_id'),
        statusMessage: readString(item, 'status_message'),
        errorMessage: readString(item, 'error_message'),
      })),
    },
  }
}

export const importSetOutputs: ToolConfig['outputs'] = {
  importSet: { type: 'string', description: 'Number of the import set, e.g. ISET0010001' },
  stagingTable: { type: 'string', description: 'Import staging table' },
  results: {
    type: 'array',
    description: 'What each transform map did with the row',
    items: {
      type: 'object',
      properties: {
        transformMap: { type: 'string', description: 'Transform map that ran' },
        table: { type: 'string', description: 'Target table' },
        displayName: { type: 'string', description: "Target table's display column" },
        displayValue: { type: 'string', description: 'Display value of the target record' },
        recordLink: { type: 'string', description: 'Table API URL of the target record' },
        status: { type: 'string', description: 'Outcome, such as inserted or updated' },
        sysId: { type: 'string', description: 'sys_id of the target record' },
        statusMessage: {
          type: 'string',
          description: "The transform's status message, if it set one",
          nullable: true,
        },
        errorMessage: {
          type: 'string',
          description: "The transform's error message, which explains a failed transform",
          nullable: true,
        },
      },
    },
  },
}

export const stagingTableParam: ToolConfig['params'] = {
  stagingTableName: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Import set staging table (e.g., imp_user or u_my_import)',
  },
}

export const importSetInsertTool: ToolConfig<
  ServiceNowImportSetInsertParams,
  ServiceNowImportSetResponse
> = {
  id: 'servicenow_import_set_insert',
  name: 'ServiceNow Import Set Insert',
  description:
    "Insert one row into an import set staging table and run its transform maps at once, returning what each map did. ServiceNow's transform maps decide the target table and coalescing.",
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    ...stagingTableParam,
    row: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The row as a JSON object of staging column names to values. ServiceNow stores values as text, so send strings.',
    },
  },

  request: {
    url: (params) =>
      `${normalizeInstanceUrl(params.instanceUrl)}/api/now/import/${safeUrlPathSegment(params.stagingTableName, 'stagingTableName')}`,
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const row = parseJsonObjectParam(params.row, 'row')
      if (!row) throw new Error('row is required')
      return row
    },
  },

  transformResponse: transformImportSetResponse,

  outputs: importSetOutputs,
}
