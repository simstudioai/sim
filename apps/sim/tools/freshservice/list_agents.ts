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
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceFilter,
  freshserviceFilteredNextPage,
  freshserviceNextPage,
  freshservicePage,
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
    'List agents, or find them with a query. A query ignores email, state and externalId and stops at page 40. Needs the Manage Agents permission.',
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
    externalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only the agent with this ID from another system',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Filter query, such as email:'a@acme.com' or ~[name]:'ann' for starts-with",
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      params.query?.trim()
        ? freshserviceUrl(params.domain, '/agents', {
            query: freshserviceFilter(params.query),
            active: params.active,
            ...freshservicePage(params),
          })
        : freshserviceUrl(params.domain, '/agents', {
            email: params.email?.trim(),
            active: params.active,
            state: params.state,
            external_id: params.externalId?.trim() || undefined,
            ...freshservicePage(params),
          }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const entries = toArray(data.agents)
    return {
      success: true,
      output: {
        agents: entries.map((entry) => mapFreshservice(entry, FRESHSERVICE_AGENT_PROPERTIES)),
        nextPage: params?.query?.trim()
          ? freshserviceFilteredNextPage(response, {
              count: entries.length,
              page: params.page,
              perPage: params.perPage,
              lastPage: 40,
            })
          : freshserviceNextPage(response),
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
