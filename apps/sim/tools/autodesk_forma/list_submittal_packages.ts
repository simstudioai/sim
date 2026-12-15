import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  SUBMITTAL_PACKAGE_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import { FORMA_OFFSET_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListSubmittalPackagesParams,
  AutodeskFormaListSubmittalPackagesResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  joinList,
  mapPagination,
  mapSubmittalPackage,
  nextOffset,
  optionalNumber,
  pageResults,
  userApiHeaders,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListSubmittalPackagesTool: ToolConfig<
  AutodeskFormaListSubmittalPackagesParams,
  AutodeskFormaListSubmittalPackagesResponse
> = {
  id: 'autodesk_forma_list_submittal_packages',
  name: 'Autodesk Forma List Submittal Packages',
  description:
    'List the submittal packages of an Autodesk Construction Cloud project, whose IDs filter List Submittal Items. Not available for BIM 360 projects.',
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
      description: 'Partial match on the package number, title, or spec section number',
    },
    specId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated spec section IDs (UUIDs) the packages belong to',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields with asc or desc (e.g., "title asc"): id, identifier, title, description, spec, spec.identifier',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum packages to return, 1-50 (default 20)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/submittals/v2', params.projectId, '/packages'), {
        search: params.search,
        'filter[specId]': joinList(params.specId),
        sort: params.sort,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => userApiHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const packages = pageResults(data).map(mapSubmittalPackage)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { packages, pagination, nextOffset: nextOffset(pagination, packages.length) },
    }
  },

  outputs: {
    packages: {
      type: 'array',
      description: 'Submittal packages on this page',
      items: { type: 'object', properties: SUBMITTAL_PACKAGE_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
