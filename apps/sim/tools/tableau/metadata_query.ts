import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { readJsonObject } from '@/tools/shared/json-param'
import type {
  TableauMetadataQueryParams,
  TableauMetadataQueryResponse,
} from '@/tools/tableau/types'
import {
  readTableauJson,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_WRITE,
  tableauMetadataUrl,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * @see https://help.tableau.com/current/api/metadata_api/en-us/docs/meta_api_start.html
 */
export const tableauMetadataQueryTool: ToolConfig<
  TableauMetadataQueryParams,
  TableauMetadataQueryResponse
> = {
  id: 'tableau_metadata_query',
  name: 'Tableau Metadata Query',
  description:
    'Run a GraphQL query against the Tableau Metadata API to explore content and lineage: which workbooks use a data source, the tables and columns behind it, and its owners. The Metadata API only reads',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.GRAPHQL_ERRORS,
  oauth: TABLEAU_OAUTH,
  params: {
    ...TABLEAU_AUTH_PARAMS,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'GraphQL query, e.g. { publishedDatasources { name downstreamWorkbooks { name } } }',
    },
    variables: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Values for the variables the query declares, as a JSON object',
    },
  },
  request: {
    ...TABLEAU_WRITE,
    method: 'POST',
    url: tableauMetadataUrl,
    body: (params) => {
      const query = params.query?.trim()
      if (!query) throw new Error('GraphQL query is required')
      const variables = readJsonObject(params.variables, 'Variables must be a JSON object')
      return variables ? { query, variables } : { query }
    },
  },
  transformResponse: async (response) => {
    const body = await readTableauJson(response)
    return {
      success: true,
      output: {
        data: toRecordOrNull(body.data),
        errors: toArray(body.errors).map((error) => {
          const message = toRecord(error).message
          return { message: typeof message === 'string' ? message : null }
        }),
      },
    }
  },
  outputs: {
    data: {
      type: 'json',
      description: 'Query result, shaped by the query',
      nullable: true,
    },
    errors: {
      type: 'array',
      description: 'GraphQL errors Tableau reported for the query',
      items: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'Error message', nullable: true },
        },
      },
    },
  },
}
