import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
} from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  VERSION_SET_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import {
  FORMA_ACT_AS_USER_PARAMS,
  FORMA_OFFSET_PARAMS,
  FORMA_PROJECT_PARAMS,
} from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListVersionSetsParams,
  AutodeskFormaListVersionSetsResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  mapPagination,
  mapVersionSet,
  nextOffset,
  optionalNumber,
  pageResults,
  sheetsHeaders,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListVersionSetsTool: ToolConfig<
  AutodeskFormaListVersionSetsParams,
  AutodeskFormaListVersionSetsResponse
> = {
  id: 'autodesk_forma_list_version_sets',
  name: 'Autodesk Forma List Version Sets',
  description:
    'List the sheet version sets (issuances) in an Autodesk Construction Cloud project. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
    ...FORMA_PROJECT_PARAMS,
    ...FORMA_ACT_AS_USER_PARAMS,
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort: "issuanceDate asc", "issuanceDate desc", "name asc", or "name desc"',
    },
    collectionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only version sets in this collection',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum version sets to return (default 200)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/sheets/v1', params.projectId, '/version-sets'), {
        sort: params.sort,
        collectionId: params.collectionId,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => sheetsHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const versionSets = pageResults(data).map(mapVersionSet)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { versionSets, pagination, nextOffset: nextOffset(pagination, versionSets.length) },
    }
  },

  outputs: {
    versionSets: {
      type: 'array',
      description: 'Version sets on this page',
      items: { type: 'object', properties: VERSION_SET_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
