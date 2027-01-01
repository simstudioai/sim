import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ROLE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRolesParams,
  FreshserviceRolesResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRolesTool: ToolConfig<
  FreshserviceListRolesParams,
  FreshserviceRolesResponse
> = {
  id: 'freshservice_list_roles',
  name: 'Freshservice List Roles',
  description:
    'List agent and admin roles, to find the role IDs for Create or Update Agent. Needs the View Roles permission.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => freshserviceUrl(params.domain, '/roles', freshservicePage(params)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        roles: toArray(data.roles).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_ROLE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    roles: {
      type: 'array',
      description: 'Roles on this page',
      items: { type: 'object', properties: FRESHSERVICE_ROLE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
