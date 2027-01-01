import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauGetUserParams, TableauGetUserResponse } from '@/tools/tableau/types'
import {
  mapUser,
  readTableauJson,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_READ,
  tableauId,
  tableauSiteUrl,
  USER_PROPERTIES,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauGetUserTool: ToolConfig<TableauGetUserParams, TableauGetUserResponse> = {
  id: 'tableau_get_user',
  name: 'Tableau Get User',
  description:
    'Get a Tableau user on the site: name, email, site role, and last sign-in. Needs a site or server administrator',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
  oauth: TABLEAU_OAUTH,
  params: {
    ...TABLEAU_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID, from List Users',
    },
  },
  request: {
    ...TABLEAU_READ,
    url: (params) => tableauSiteUrl(params, `/users/${tableauId(params.userId, 'User ID')}`),
  },
  transformResponse: async (response) => {
    const user = toRecord((await readTableauJson(response)).user)
    return { success: true, output: { user: mapUser(user) } }
  },
  outputs: {
    user: { type: 'object', description: 'The user', properties: USER_PROPERTIES },
  },
}
