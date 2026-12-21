import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  ATTRIBUTE_MAPPING_PROPERTIES,
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListAttributeMappingsParams,
  AutodeskFormaListAttributeMappingsResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  issuesHeaders,
  joinList,
  mapAttributeMapping,
  mapPagination,
  nextOffset,
  optionalNumber,
  pageResults,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListIssueAttributeMappingsTool: ToolConfig<
  AutodeskFormaListAttributeMappingsParams,
  AutodeskFormaListAttributeMappingsResponse
> = {
  id: 'autodesk_forma_list_issue_attribute_mappings',
  name: 'Autodesk Forma List Issue Custom Attribute Mappings',
  description:
    'List which issue custom attributes apply to which issue types and subtypes in an Autodesk Construction Cloud project.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    attributeDefinitionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated custom attribute definition IDs',
    },
    mappedItemId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated project, issue type, or subtype IDs. Inherited mappings (a subtype inherits its type) are not returned',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum mappings to return, 1-200 (default 200)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(
        formaProjectUrl('/construction/issues/v1', params.projectId, '/issue-attribute-mappings'),
        {
          'filter[attributeDefinitionId]': joinList(params.attributeDefinitionId),
          'filter[mappedItemId]': joinList(params.mappedItemId),
          limit: optionalNumber(params.limit, 'Limit'),
          offset: optionalNumber(params.offset, 'Offset'),
        }
      ),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const attributeMappings = pageResults(data).map(mapAttributeMapping)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: {
        attributeMappings,
        pagination,
        nextOffset: nextOffset(pagination, attributeMappings.length),
      },
    }
  },

  outputs: {
    attributeMappings: {
      type: 'array',
      description: 'Custom attribute mappings on this page',
      items: { type: 'object', properties: ATTRIBUTE_MAPPING_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
