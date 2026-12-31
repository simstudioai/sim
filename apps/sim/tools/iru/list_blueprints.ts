import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruListBlueprintsParams, IruListBlueprintsResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_BLUEPRINT_PROPERTIES,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruHeaders,
  iruUrl,
  iruWholeNumber,
  mapIruBlueprint,
  readIruPage,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

export const iruListBlueprintsTool: ToolConfig<IruListBlueprintsParams, IruListBlueprintsResponse> =
  {
    id: 'iru_list_blueprints',
    name: 'Iru List Blueprints',
    description:
      'List the blueprints in an Iru tenant with their device counts, optionally filtered by name.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.IRU_ERRORS,
    oauth: IRU_OAUTH,
    params: {
      ...IRU_AUTH_PARAMS,
      blueprintName: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Blueprint name, or part of one',
      },
      limit: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Blueprints per page',
      },
      offset: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Number of blueprints to skip, for paging',
      },
    },
    request: {
      url: (params) =>
        iruUrl(params, '/blueprints', {
          name: params.blueprintName,
          limit: iruWholeNumber(params.limit, 'Limit', 1),
          offset: iruWholeNumber(params.offset, 'Offset', 0),
        }),
      method: 'GET',
      headers: iruHeaders,
      redirectPolicy: () => IRU_REDIRECT_POLICY,
      retry: IRU_READ_RETRY,
    },
    transformResponse: async (response) => {
      const page = readIruPage(await response.json())
      return {
        success: true,
        output: {
          blueprints: page.results.map(mapIruBlueprint),
          count: page.count,
          hasMore: page.hasMore,
        },
      }
    },
    outputs: {
      blueprints: {
        type: 'array',
        description: 'Blueprints on this page (enrollment codes are left out)',
        items: { type: 'json', properties: IRU_BLUEPRINT_PROPERTIES },
      },
      count: { type: 'number', description: 'Total matching blueprints', nullable: true },
      hasMore: { type: 'boolean', description: 'Whether more blueprints follow this page' },
    },
  }
