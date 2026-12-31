import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminListUsersParams,
  type GoogleWorkspaceAdminListUsersResponse,
  NEXT_PAGE_TOKEN_OUTPUT,
  USERS_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  DEFAULT_CUSTOMER,
  DIRECTORY_API_BASE,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapUser,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listUsersTool: ToolConfig<
  GoogleWorkspaceAdminListUsersParams,
  GoogleWorkspaceAdminListUsersResponse
> = {
  id: 'google_workspace_admin_list_users',
  name: 'Google Workspace List Users',
  description: 'List or search the users in a Google Workspace account or domain',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.user],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    customerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Customer ID of the account. Defaults to my_customer, your own account, unless a domain is set',
    },
    domain: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'List users in only this domain (e.g. example.com)',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Search query, such as "email:jane*", "orgUnitPath=/Sales", or "isSuspended=true"',
    },
    showDeleted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'List users deleted in the last 20 days instead of current users',
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by email, givenName, or familyName',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ASCENDING or DESCENDING',
    },
    projection: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'basic (default), full, or custom. custom needs customFieldMask; full and custom return custom schema fields',
    },
    customFieldMask: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated custom schema names to return when projection is custom',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Users per page, 1 to 500. Defaults to 100',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Token from a previous call, to read the next page',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(`${DIRECTORY_API_BASE}/users`)
      const domain = params.domain?.trim()
      const customer = params.customerId?.trim() || (domain ? undefined : DEFAULT_CUSTOMER)
      setQueryParams(url, {
        customer,
        domain,
        query: params.query?.trim(),
        showDeleted: params.showDeleted ? 'true' : undefined,
        orderBy: params.orderBy,
        sortOrder: params.sortOrder,
        projection: params.projection,
        customFieldMask: params.customFieldMask?.trim(),
        maxResults: params.maxResults,
        pageToken: params.pageToken?.trim(),
      })
      return url.toString()
    },
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    return {
      success: true,
      output: {
        users: toArray(data.users).map(mapUser),
        nextPageToken: toStringOrNull(data.nextPageToken),
      },
    }
  },

  outputs: {
    users: USERS_OUTPUT,
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
