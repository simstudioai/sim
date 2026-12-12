import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_AGENT_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAgentsPageResponse,
  FreshserviceListAgentsParams,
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

export const freshserviceListAgentsTool: ToolConfig<
  FreshserviceListAgentsParams,
  FreshserviceAgentsPageResponse
> = {
  id: 'freshservice_list_agents',
  name: 'Freshservice List Agents',
  description:
    'List agents, or find them with a query. Queries return 30 per page and stop at page 40. Needs the Manage Agents permission.',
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
      description: 'Only the agent with this email',
    },
    active: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only active (true) or deactivated (false) agents',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'fulltime or occasional',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Filter query, such as email:'a@acme.com' or ~[name]:'ann' for starts-with",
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
      freshserviceUrl(params.domain, '/agents', {
        email: params.email?.trim(),
        active: params.active,
        state: params.state,
        query: params.query?.trim() ? freshserviceQuery(params.query) : undefined,
        ...freshserviceQueryPage(params, Boolean(params.query?.trim())),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const entries = toArray(data.agents)
    return {
      success: true,
      output: {
        agents: entries.map((entry) => mapFreshservice(entry, FRESHSERVICE_AGENT_PROPERTIES)),
        nextPage:
          freshserviceNextPage(response) ??
          (params?.query?.trim()
            ? freshserviceNextPageByCount(entries.length, params?.page)
            : null),
      },
    }
  },
  outputs: {
    agents: {
      type: 'array',
      description: 'Agents on this page',
      items: { type: 'object', properties: FRESHSERVICE_AGENT_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
