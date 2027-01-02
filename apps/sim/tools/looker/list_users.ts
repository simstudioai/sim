import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerListUsersParams, LookerUsersResponse } from '@/tools/looker/types'
import {
  LOOKER_USER_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerPageParams,
  lookerPageQuery,
  lookerReadRequest,
  lookerUrl,
  mapLookerUser,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/User/all_users */
export const lookerListUsersTool: ToolConfig<LookerListUsersParams, LookerUsersResponse> = {
  id: 'looker_list_users',
  name: 'Looker List Users',
  description: 'List Looker users a page at a time',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    ...lookerPageParams,
  },
  request: {
    ...lookerReadRequest,
    url: (params) => lookerUrl(params.instanceUrl, '/users', lookerPageQuery(params)),
  },
  transformResponse: async (response) => {
    const users = (await readLookerRecords(response)).map(mapLookerUser)
    return { success: true, output: { users, count: users.length } }
  },
  outputs: {
    users: {
      type: 'array',
      description: 'Users',
      items: { type: 'object', properties: LOOKER_USER_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of users on this page' },
  },
}
