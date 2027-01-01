import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerCreateSqlQueryParams, LookerCreateSqlQueryResponse } from '@/tools/looker/types'
import {
  LOOKER_SQL_QUERY_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerText,
  lookerUrl,
  lookerWriteRequest,
  mapLookerSqlQuery,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Saves a SQL Runner query on a database connection, or on the connection of a LookML model, to
 * run with Run SQL Query. Either the connection or the model is required.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Query/create_sql_query
 */
export const lookerCreateSqlQueryTool: ToolConfig<
  LookerCreateSqlQueryParams,
  LookerCreateSqlQueryResponse
> = {
  id: 'looker_create_sql_query',
  name: 'Looker Create SQL Query',
  description:
    'Save a SQL Runner query on a database connection or a model’s connection, and get the slug to run it with',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    sql: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'SQL to run on the database',
    },
    connectionName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Database connection name (this or Model Name is required)',
    },
    modelName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'LookML model whose connection to use (this or Connection Name is required)',
    },
  },
  request: {
    ...lookerWriteRequest,
    url: (params) => lookerUrl(params.instanceUrl, '/sql_queries'),
    body: (params) => {
      const sql = lookerText(params.sql)
      const connectionName = lookerText(params.connectionName)
      const modelName = lookerText(params.modelName)
      if (!sql) throw new Error('SQL is required')
      if (!connectionName && !modelName) {
        throw new Error('Connection Name or Model Name is required')
      }
      return {
        sql,
        ...(connectionName && { connection_name: connectionName }),
        ...(modelName && { model_name: modelName }),
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { sqlQuery: mapLookerSqlQuery(await readLookerRecord(response)) },
  }),
  outputs: {
    sqlQuery: {
      type: 'object',
      description: 'The saved SQL Runner query',
      properties: LOOKER_SQL_QUERY_PROPERTIES,
    },
  },
}
