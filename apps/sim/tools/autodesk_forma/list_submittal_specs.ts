import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  SUBMITTAL_SPEC_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import { FORMA_OFFSET_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListSubmittalSpecsParams,
  AutodeskFormaListSubmittalSpecsResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  mapPagination,
  mapSubmittalSpec,
  nextOffset,
  optionalNumber,
  pageResults,
  userApiHeaders,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListSubmittalSpecsTool: ToolConfig<
  AutodeskFormaListSubmittalSpecsParams,
  AutodeskFormaListSubmittalSpecsResponse
> = {
  id: 'autodesk_forma_list_submittal_specs',
  name: 'Autodesk Forma List Submittal Spec Sections',
  description:
    'List the submittal spec sections of an Autodesk Construction Cloud project, whose IDs filter List Submittal Items. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_PROJECT_PARAMS,
    search: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Partial match on the spec section number or title',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields with asc or desc (e.g., "identifier asc"): identifier, title',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum spec sections to return, 1-50 (default 20)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/submittals/v2', params.projectId, '/specs'), {
        search: params.search,
        sort: params.sort,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => userApiHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const specs = pageResults(data).map(mapSubmittalSpec)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { specs, pagination, nextOffset: nextOffset(pagination, specs.length) },
    }
  },

  outputs: {
    specs: {
      type: 'array',
      description: 'Spec sections on this page',
      items: { type: 'object', properties: SUBMITTAL_SPEC_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
