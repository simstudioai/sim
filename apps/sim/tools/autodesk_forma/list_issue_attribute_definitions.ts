import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  ATTRIBUTE_DEFINITION_PROPERTIES,
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ISSUES_REGION_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListAttributeDefinitionsParams,
  AutodeskFormaListAttributeDefinitionsResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  issuesHeaders,
  joinList,
  mapAttributeDefinition,
  mapPagination,
  nextOffset,
  optionalNumber,
  pageResults,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListIssueAttributeDefinitionsTool: ToolConfig<
  AutodeskFormaListAttributeDefinitionsParams,
  AutodeskFormaListAttributeDefinitionsResponse
> = {
  id: 'autodesk_forma_list_issue_attribute_definitions',
  name: 'Autodesk Forma List Issue Custom Attributes',
  description:
    'List the custom attribute definitions for issues in an Autodesk Construction Cloud project, including the options of list attributes.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    dataType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated data types to return: list, text, paragraph, numeric',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum definitions to return, 1-200 (default 200)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(
        formaProjectUrl(
          '/construction/issues/v1',
          params.projectId,
          '/issue-attribute-definitions'
        ),
        {
          'filter[dataType]': joinList(params.dataType),
          limit: optionalNumber(params.limit, 'Limit'),
          offset: optionalNumber(params.offset, 'Offset'),
        }
      ),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const attributeDefinitions = pageResults(data).map(mapAttributeDefinition)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: {
        attributeDefinitions,
        pagination,
        nextOffset: nextOffset(pagination, attributeDefinitions.length),
      },
    }
  },

  outputs: {
    attributeDefinitions: {
      type: 'array',
      description: 'Custom attribute definitions on this page',
      items: { type: 'object', properties: ATTRIBUTE_DEFINITION_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
