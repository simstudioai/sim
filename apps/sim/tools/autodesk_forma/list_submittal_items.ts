import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import {
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
  SUBMITTAL_ITEM_PROPERTIES,
} from '@/tools/autodesk_forma/outputs'
import { FORMA_OFFSET_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListSubmittalItemsParams,
  AutodeskFormaListSubmittalItemsResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaProjectUrl,
  joinList,
  mapPagination,
  mapSubmittalItem,
  nextOffset,
  optionalNumber,
  pageResults,
  userApiHeaders,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListSubmittalItemsTool: ToolConfig<
  AutodeskFormaListSubmittalItemsParams,
  AutodeskFormaListSubmittalItemsResponse
> = {
  id: 'autodesk_forma_list_submittal_items',
  name: 'Autodesk Forma List Submittal Items',
  description:
    'List submittal items in an Autodesk Construction Cloud project, with filters and paging. Void items are excluded and drafts are visible only to managers. Not available for BIM 360 projects.',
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
      description:
        'Partial match on the item number, title, spec section number, or ball-in-court holder',
    },
    statusId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated status IDs: 1 required, 2 open, 3 closed, 4 void, 5 empty, 6 draft',
    },
    stateId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated workflow states: sbc-1 (waiting for submission), mgr-1 (open, submitted), rev (in review), mgr-2 (reviewed), sbc-2 (closed), void, draft',
    },
    specId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated spec section IDs (id from List Submittal Spec Sections)',
    },
    packageId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated package IDs (id from List Submittal Packages), or noPackage for items outside any package',
    },
    ballInCourtUsers: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated Autodesk IDs of users who hold the ball in court',
    },
    dueDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Due date (YYYY-MM-DD) or range "start..end"',
    },
    updatedAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Last-updated date (YYYY-MM-DD) or range "start..end"',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields, each with an optional asc or desc suffix (e.g., "dueDate asc"). Fields include title, identifier, customIdentifier, dueDate, createdAt, updatedAt, statusId, stateId, priority, specIdentifier, packageIdentifier, revision',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum items to return, 1-50 (default 20)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(formaProjectUrl('/construction/submittals/v2', params.projectId, '/items'), {
        search: params.search,
        'filter[statusId]': joinList(params.statusId),
        'filter[stateId]': joinList(params.stateId),
        'filter[specId]': joinList(params.specId),
        'filter[packageId]': joinList(params.packageId),
        'filter[ballInCourtUsers]': joinList(params.ballInCourtUsers),
        'filter[dueDate]': params.dueDate,
        'filter[updatedAt]': params.updatedAt,
        sort: params.sort,
        limit: optionalNumber(params.limit, 'Limit'),
        offset: optionalNumber(params.offset, 'Offset'),
      }),
    method: 'GET',
    headers: (params) => userApiHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const submittalItems = pageResults(data).map(mapSubmittalItem)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: {
        submittalItems,
        pagination,
        nextOffset: nextOffset(pagination, submittalItems.length),
      },
    }
  },

  outputs: {
    submittalItems: {
      type: 'array',
      description: 'Submittal items on this page',
      items: { type: 'object', properties: SUBMITTAL_ITEM_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
