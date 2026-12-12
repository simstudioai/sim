import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CHANGE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceChangesPageResponse,
  FreshserviceListChangesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshserviceNextPageByCount,
  freshserviceNextPageOf,
  freshserviceNumber,
  freshserviceQuery,
  freshserviceQueryPage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListChangesTool: ToolConfig<
  FreshserviceListChangesParams,
  FreshserviceChangesPageResponse
> = {
  id: 'freshservice_list_changes',
  name: 'Freshservice List Changes',
  description: 'List changes, newest first. Use query or view, not both.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter query, such as priority:4 OR status:1; not with view',
    },
    view: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name or ID of a saved view, such as my_open; not with query',
    },
    updatedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only changes updated since this time (ISO 8601)',
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort by, such as created_at',
    },
    orderType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'asc or desc (default)',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted, or 0 for every workspace',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
    },
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 100 (default 30)',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/changes', {
        query: params.query?.trim() ? freshserviceQuery(params.query) : undefined,
        view: params.view?.trim(),
        updated_since: params.updatedSince?.trim(),
        order_by: params.orderBy,
        order_type: params.orderType,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshserviceQueryPage(params, Boolean(params.query?.trim())),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        changes: toArray(data.changes).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_CHANGE_PROPERTIES)
        ),
        nextPage:
          freshserviceNextPage(response) ??
          (params?.query?.trim()
            ? (freshserviceNextPageOf(data.total, params.page) ??
              freshserviceNextPageByCount(toArray(data.changes).length, params.page))
            : null),
      },
    }
  },
  outputs: {
    changes: {
      type: 'array',
      description: 'Changes on this page',
      items: { type: 'object', properties: FRESHSERVICE_CHANGE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
