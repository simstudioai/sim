import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowListCatalogCategoriesParams,
  ServiceNowListCatalogCategoriesResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  toRecordArray,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listCatalogCategoriesTool: ToolConfig<
  ServiceNowListCatalogCategoriesParams,
  ServiceNowListCatalogCategoriesResponse
> = {
  id: 'servicenow_list_catalog_categories',
  name: 'List ServiceNow Catalog Categories',
  description:
    'List the categories of a ServiceNow service catalog, with each category item count and subcategories. Pass a category sys_id to List ServiceNow Catalog Items to browse it.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    catalogSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the catalog whose categories to list. Use List ServiceNow Catalogs to find it.',
    },
    topLevelOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Set to true to return only categories whose parent is the catalog itself (sysparm_top_level_only).',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum number of categories to return (sysparm_limit). ServiceNow defaults to 10,000.',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of categories to skip for pagination (sysparm_offset).',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const catalogSysId = params.catalogSysId?.trim()
      if (!catalogSysId) {
        throw new Error('A catalog sys_id is required')
      }

      const searchParams = new URLSearchParams()
      if (params.topLevelOnly !== undefined && params.topLevelOnly !== null) {
        searchParams.append('sysparm_top_level_only', String(params.topLevelOnly))
      }
      if (params.limit !== undefined && params.limit !== null) {
        searchParams.append('sysparm_limit', String(params.limit))
      }
      if (params.offset !== undefined && params.offset !== null) {
        searchParams.append('sysparm_offset', String(params.offset))
      }

      return withQueryString(
        `${baseUrl}/api/sn_sc/servicecatalog/catalogs/${safeUrlPathSegment(catalogSysId, 'catalogSysId')}/categories`,
        searchParams
      )
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const categories = toRecordArray(data.result)

    return {
      success: true,
      output: {
        categories,
        metadata: { recordCount: categories.length },
      },
    }
  },

  outputs: {
    categories: {
      type: 'array',
      description: 'Categories in the catalog',
      items: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Category sys_id' },
          title: { type: 'string', description: 'Category title' },
          description: { type: 'string', description: 'Brief category description' },
          full_description: {
            type: 'string',
            description: 'Detailed category description',
            nullable: true,
          },
          count: { type: 'number', description: 'Number of items in the category' },
          subcategories: {
            type: 'array',
            description: 'Subcategories, each {sys_id, title}',
          },
          icon: { type: 'string', description: 'Category icon' },
          header_icon: { type: 'string', description: 'Icon used on category headers' },
          homepage_image: {
            type: 'string',
            description: "Image shown on the category's home page",
          },
        },
      },
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        recordCount: { type: 'number', description: 'Number of categories returned' },
      },
    },
  },
}
