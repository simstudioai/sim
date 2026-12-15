import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowListCatalogsParams,
  ServiceNowListCatalogsResponse,
} from '@/tools/servicenow/types'
import {
  appendReadParams,
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  toRecordArray,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listCatalogsTool: ToolConfig<
  ServiceNowListCatalogsParams,
  ServiceNowListCatalogsResponse
> = {
  id: 'servicenow_list_catalogs',
  name: 'List ServiceNow Catalogs',
  description:
    'List the ServiceNow service catalogs the user can access, optionally filtered by title. Returns each catalog sys_id, which List ServiceNow Catalog Categories and List ServiceNow Catalog Items take.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    searchText: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Keyword to search for in the catalog titles (sysparm_text).',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum number of catalogs to return (sysparm_limit). ServiceNow defaults to 10,000.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const searchParams = new URLSearchParams()

      const searchText = params.searchText?.trim()
      if (searchText) searchParams.append('sysparm_text', searchText)
      appendReadParams(searchParams, { limit: params.limit })

      return withQueryString(`${baseUrl}/api/sn_sc/servicecatalog/catalogs`, searchParams)
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const catalogs = toRecordArray(data.result)

    return {
      success: true,
      output: {
        catalogs,
        metadata: { recordCount: catalogs.length },
      },
    }
  },

  outputs: {
    catalogs: {
      type: 'array',
      description: 'Service catalogs the user can access',
      items: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Catalog sys_id' },
          title: { type: 'string', description: 'Catalog title' },
          description: { type: 'string', description: 'Catalog description' },
          has_categories: {
            type: 'boolean',
            description: 'Whether the catalog contains categories',
          },
          has_items: { type: 'boolean', description: 'Whether the catalog contains items' },
          desktop_image: {
            type: 'string',
            description: 'Image shown on the desktop for this catalog',
          },
        },
      },
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        recordCount: { type: 'number', description: 'Number of catalogs returned' },
      },
    },
  },
}
