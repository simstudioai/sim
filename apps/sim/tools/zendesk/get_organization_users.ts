import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  cursorPageQuery,
  extractCursorPagingInfo,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  readZendeskJson,
  USERS_ARRAY_OUTPUT,
  ZENDESK_ACCOUNT_PARAMS,
  ZENDESK_CURSOR_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  type ZendeskPaginationParams,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

interface ZendeskGetOrganizationUsersParams extends ZendeskAccountParams, ZendeskPaginationParams {
  organizationId: string
}

/** @see https://developer.zendesk.com/api-reference/ticketing/users/users/#list-users */
export const zendeskGetOrganizationUsersTool: ToolConfig<
  ZendeskGetOrganizationUsersParams,
  ZendeskListResponse<'users'>
> = {
  id: 'zendesk_get_organization_users',
  name: 'Get Organization Users from Zendesk',
  description: 'List the users in an organization',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    organizationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Organization ID as a numeric string (e.g., "67890")',
    },
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) =>
      `${buildZendeskUrl(params.subdomain, `/organizations/${safeUrlPathSegment(params.organizationId, 'organizationId')}/users`)}?${cursorPageQuery(params)}`,
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_organization_users')
    const records = toArray<Record<string, unknown>>(data.users)
    return zendeskListOutput('users', records, extractCursorPagingInfo(data))
  },

  outputs: {
    users: USERS_ARRAY_OUTPUT,
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
