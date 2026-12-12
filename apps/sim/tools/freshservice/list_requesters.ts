import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTER_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRequestersParams,
  FreshserviceRequestersPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshserviceNextPageByCount,
  freshserviceQuery,
  freshserviceQueryPage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRequestersTool: ToolConfig<
  FreshserviceListRequestersParams,
  FreshserviceRequestersPageResponse
> = {
  id: 'freshservice_list_requesters',
  name: 'Freshservice List Requesters',
  description:
    'List requesters, or find them with a query. Queries return 30 per page and stop at page 40; results can lag recent changes by a few minutes.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only the requester with this email',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Filter query, such as primary_email:'a@acme.com' or ~[first_name|last_name]:'ann' for starts-with",
    },
    includeAgents: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include agents; needs the Manage Agents permission',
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
      freshserviceUrl(params.domain, '/requesters', {
        email: params.email?.trim(),
        query: params.query?.trim() ? freshserviceQuery(params.query) : undefined,
        include_agents: params.includeAgents || undefined,
        ...freshserviceQueryPage(params, Boolean(params.query?.trim())),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const entries = toArray(data.requesters)
    return {
      success: true,
      output: {
        requesters: entries.map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_REQUESTER_PROPERTIES)
        ),
        nextPage:
          freshserviceNextPage(response) ??
          (params?.query?.trim()
            ? freshserviceNextPageByCount(entries.length, params?.page)
            : null),
      },
    }
  },
  outputs: {
    requesters: {
      type: 'array',
      description: 'Requesters on this page',
      items: { type: 'object', properties: FRESHSERVICE_REQUESTER_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
