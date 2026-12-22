import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminListOrgUnitsParams,
  type GoogleWorkspaceAdminListOrgUnitsResponse,
  ORG_UNITS_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapOrgUnit,
  orgUnitsPath,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listOrgUnitsTool: ToolConfig<
  GoogleWorkspaceAdminListOrgUnitsParams,
  GoogleWorkspaceAdminListOrgUnitsResponse
> = {
  id: 'google_workspace_admin_list_org_units',
  name: 'Google Workspace List Org Units',
  description: 'List the organizational units in a Google Workspace account',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.orgUnit],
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
      description: 'Customer ID of the account. Defaults to my_customer, your own account',
    },
    orgUnitPath: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'List the org units below this path or ID. Defaults to the top level',
    },
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'children (default) for direct children only, all for every level, or allIncludingParent to include the parent too',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(orgUnitsPath(params.customerId))
      setQueryParams(url, { orgUnitPath: params.orgUnitPath?.trim(), type: params.type })
      return url.toString()
    },
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    return { success: true, output: { orgUnits: toArray(data.organizationUnits).map(mapOrgUnit) } }
  },

  outputs: {
    orgUnits: ORG_UNITS_OUTPUT,
  },
}
