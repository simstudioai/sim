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
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceFilter,
  freshserviceFilteredNextPage,
  freshserviceNextPage,
  freshserviceNumber,
  freshservicePage,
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
  description: 'List changes. Use query or view, not both.',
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
      description: 'Filter query, such as priority:4 OR status:1; not with view or filterName',
    },
    view: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name or ID of a saved view, such as my_open; not with query or filterName',
    },
    filterName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Ready-made filter: my_open, unassigned, closed, release_requested, deleted or all; not with query or view',
    },
    requesterId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only changes requested by this user ID',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only changes requested by the person with this email address',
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
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/changes', {
        query: freshserviceFilter(params.query),
        view: params.view?.trim(),
        filter_name: params.filterName?.trim() || undefined,
        requester_id: freshserviceNumber(params.requesterId, 'requesterId'),
        email: params.email?.trim() || undefined,
        updated_since: params.updatedSince?.trim(),
        order_by: params.orderBy,
        order_type: params.orderType,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const entries = toArray(data.changes)
    return {
      success: true,
      output: {
        changes: entries.map((entry) => mapFreshservice(entry, FRESHSERVICE_CHANGE_PROPERTIES)),
        nextPage: params?.query?.trim()
          ? freshserviceFilteredNextPage(response, {
              count: entries.length,
              page: params.page,
              perPage: params.perPage,
              total: data.total,
            })
          : freshserviceNextPage(response),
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
