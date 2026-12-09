import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  FoundryGetDatasetSchemaParams,
  FoundryGetDatasetSchemaResponse,
} from '@/tools/palantir_foundry/types'
import {
  branchNameParam,
  datasetPath,
  datasetRidParam,
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  readRecord,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetDatasetSchemaTool: ToolConfig<
  FoundryGetDatasetSchemaParams,
  FoundryGetDatasetSchemaResponse
> = {
  id: 'palantir_foundry_get_dataset_schema',
  name: 'Palantir Foundry Get Dataset Schema',
  description: 'List the columns of a Foundry dataset and their types.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    datasetRid: datasetRidParam,
    branchName: branchNameParam,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(params.instanceUrl, `${datasetPath(params)}/getSchema`, {
        branchName: params.branchName?.trim(),
      }),
  },
  transformResponse: async (response) => {
    const body = await readRecord(response)
    const fields = toRecord(body.schema).fieldSchemaList
    return {
      success: true,
      output: {
        columns: (Array.isArray(fields) ? fields.map(toRecord) : []).map((field) => ({
          name: toStringOrNull(field.name),
          type: toStringOrNull(field.type),
          nullable: field.nullable === true,
        })),
        branchName: toStringOrNull(body.branchName),
      },
    }
  },
  outputs: {
    columns: {
      type: 'array',
      description: 'Columns in order',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Column name', nullable: true },
          type: { type: 'string', description: 'Column type, e.g. STRING', nullable: true },
          nullable: { type: 'boolean', description: 'Whether values may be null' },
        },
      },
    },
    branchName: { type: 'string', description: 'Branch the schema was read from', nullable: true },
  },
}
