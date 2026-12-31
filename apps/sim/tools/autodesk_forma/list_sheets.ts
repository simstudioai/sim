import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
} from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  SHEET_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ACT_AS_USER_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListSheetsParams,
  AutodeskFormaListSheetsResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  mapPagination,
  mapSheet,
  nextOffset,
  optionalBoolean,
  optionalNumber,
  pageResults,
  sheetsHeaders,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListSheetsTool: ToolConfig<
  AutodeskFormaListSheetsParams,
  AutodeskFormaListSheetsResponse
> = {
  id: 'autodesk_forma_list_sheets',
  name: 'Autodesk Forma List Sheets',
  description:
    'List the sheets in an Autodesk Construction Cloud project, by default the current version of each ungrouped sheet. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
    ...FORMA_PROJECT_PARAMS,
    ...FORMA_ACT_AS_USER_PARAMS,
    versionSetId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only sheets in this version set (then all versions are returned by default)',
    },
    currentOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only the current version of each sheet (default true, or false when a version set is given)',
    },
    searchText: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Case-sensitive text matched against the sheet number and title',
    },
    tags: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated tags to filter by; __UNTAGGED matches sheets without tags',
    },
    withAllTags: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Require every listed tag instead of any of them',
    },
    isDeleted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return deleted sheets instead of active ones (default false)',
    },
    collectionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Collection ID, or * for every collection (default: ungrouped sheets only)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum sheets to return, 1-100 (default 100)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/sheets/v1', params.projectId, '/sheets'), {
        'filter[versionSetId]': params.versionSetId,
        currentOnly: optionalBoolean(params.currentOnly),
        searchText: params.searchText,
        'filter[tags]': splitList(params.tags),
        withAllTags: optionalBoolean(params.withAllTags),
        isDeleted: optionalBoolean(params.isDeleted),
        collectionId: params.collectionId,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => sheetsHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const sheets = pageResults(data).map(mapSheet)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { sheets, pagination, nextOffset: nextOffset(pagination, sheets.length) },
    }
  },

  outputs: {
    sheets: {
      type: 'array',
      description: 'Sheets on this page',
      items: { type: 'object', properties: SHEET_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
