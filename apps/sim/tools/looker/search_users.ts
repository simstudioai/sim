import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerSearchUsersParams, LookerUsersResponse } from '@/tools/looker/types'
import {
  LOOKER_USER_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerPageParams,
  lookerPageQuery,
  lookerReadRequest,
  lookerText,
  lookerUrl,
  mapLookerUser,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Searches users. Looker limits what each caller sees: admins see full details, other users may
 * see only names.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/User/search_users
 */
export const lookerSearchUsersTool: ToolConfig<LookerSearchUsersParams, LookerUsersResponse> = {
  id: 'looker_search_users',
  name: 'Looker Search Users',
  description:
    'Find users by name, email, group, or status. Text matches ignore case and accept % and _ wildcards',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    firstName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match the first name',
    },
    lastName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match the last name',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match the email address (needs permission to see full user details)',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match a user ID, or several separated by commas',
    },
    groupId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only direct members of this group',
    },
    isDisabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'true for only disabled accounts, false for only active ones',
    },
    isServiceAccount: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'true for only service accounts, false for all other users',
    },
    filterOr: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match any of the criteria instead of all of them',
    },
    ...lookerPageParams,
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(params.instanceUrl, '/users/search', {
        first_name: lookerText(params.firstName),
        last_name: lookerText(params.lastName),
        email: lookerText(params.email),
        id: lookerText(params.userId),
        group_id: lookerText(params.groupId),
        is_disabled: toBooleanFromInput(params.isDisabled),
        is_service_account: toBooleanFromInput(params.isServiceAccount),
        filter_or: toBooleanFromInput(params.filterOr),
        ...lookerPageQuery(params),
      }),
  },
  transformResponse: async (response) => {
    const users = (await readLookerRecords(response)).map(mapLookerUser)
    return { success: true, output: { users, count: users.length } }
  },
  outputs: {
    users: {
      type: 'array',
      description: 'Users found',
      items: { type: 'object', properties: LOOKER_USER_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of users on this page' },
  },
}
