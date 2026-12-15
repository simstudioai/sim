import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  RFI_TYPE_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import { FORMA_OFFSET_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListRfiTypesParams,
  AutodeskFormaListRfiTypesResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  mapPagination,
  mapRfiType,
  nextOffset,
  optionalNumber,
  pageResults,
  userApiHeaders,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

const RFI_TYPE_STATUSES = ['active', 'inactive', 'hidden']

export const autodeskFormaListRfiTypesTool: ToolConfig<
  AutodeskFormaListRfiTypesParams,
  AutodeskFormaListRfiTypesResponse
> = {
  id: 'autodesk_forma_list_rfi_types',
  name: 'Autodesk Forma List RFI Types',
  description:
    'List the RFI types of an Autodesk Construction Cloud project with the disciplines, categories, defaults, and assignees each allows. Use it before creating or updating an RFI. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_PROJECT_PARAMS,
    rfiTypeStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only types with these statuses: active, inactive, or hidden (comma-separate several)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum RFI types to return, 1-200 (default 10)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) => {
      const statuses = splitList(params.rfiTypeStatus)
      if (statuses.some((status) => !RFI_TYPE_STATUSES.includes(status))) {
        throw new Error('RFI type status must be active, inactive, or hidden')
      }
      const status = statuses.length > 0 ? statuses.join(',') : undefined
      return withQuery(formaProjectUrl('/construction/rfis/v3', params.projectId, '/rfi-types'), {
        'filter[status]': status,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      })
    },
    method: 'GET',
    headers: (params) => userApiHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const rfiTypes = pageResults(data).map(mapRfiType)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { rfiTypes, pagination, nextOffset: nextOffset(pagination, rfiTypes.length) },
    }
  },

  outputs: {
    rfiTypes: {
      type: 'array',
      description: 'RFI types on this page',
      items: { type: 'object', properties: RFI_TYPE_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
