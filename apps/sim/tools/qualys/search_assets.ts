import { QUALYS_CSAM_ASSET_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysSearchAssetsParams, QualysSearchAssetsResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysSearchAssetsTool: InternalToolConfig<
  QualysSearchAssetsParams,
  QualysSearchAssetsResponse
> = {
  id: 'qualys_search_assets',
  name: 'Qualys Search Assets',
  description:
    'Search the Qualys CyberSecurity Asset Management inventory (Windows, Linux and Mac) by filter, with operating system and hardware lifecycle, agent check-in, tags and optionally installed software. Returns one page; pass lastSeenAssetId back for the next.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    filters: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filters using CSAM field tokens and operators, for example [{"field":"operatingSystem.category1","operator":"EQUALS","value":"Mac"}]',
      items: {
        type: 'object',
        properties: {
          field: { type: 'string' },
          operator: { type: 'string' },
          value: { type: 'string' },
        },
        required: ['field', 'operator', 'value'],
      },
    },
    filterOperation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How to combine filters: AND (default) or OR',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Assets per page, 1 to 300 (default 100)',
    },
    lastSeenAssetId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Start after this asset ID; pass the previous page's lastSeenAssetId",
    },
    includeSoftware: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include installed software (much longer output)',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_search_assets',
      accessToken: params.accessToken,
      domain: params.domain,
      filters: params.filters,
      filterOperation: params.filterOperation,
      pageSize: params.pageSize,
      lastSeenAssetId: params.lastSeenAssetId,
      includeSoftware: params.includeSoftware,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysSearchAssetsResponse>(
    'Failed to search Qualys assets'
  ),

  outputs: {
    assets: {
      type: 'array',
      description: 'Assets in this page',
      items: { type: 'object', properties: QUALYS_CSAM_ASSET_OUTPUT_PROPERTIES },
    },
    count: { type: 'number', description: 'Assets in this page' },
    hasMore: { type: 'boolean', description: 'Whether more assets match' },
    lastSeenAssetId: {
      type: 'string',
      nullable: true,
      description: 'Pass as lastSeenAssetId to get the next page',
    },
  },
}
