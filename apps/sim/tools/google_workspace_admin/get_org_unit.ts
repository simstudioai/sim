import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminOrgUnitParams,
  type GoogleWorkspaceAdminOrgUnitResponse,
  ORG_UNIT_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  encodeOrgUnitPath,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapOrgUnit,
  orgUnitsPath,
  readJson,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const getOrgUnitTool: ToolConfig<
  GoogleWorkspaceAdminOrgUnitParams,
  GoogleWorkspaceAdminOrgUnitResponse
> = {
  id: 'google_workspace_admin_get_org_unit',
  name: 'Google Workspace Get Org Unit',
  description: 'Get an organizational unit by path or ID',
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
      required: true,
      visibility: 'user-or-llm',
      description: 'Full path of the org unit, such as /Sales/West, or its unique org unit ID',
    },
  },

  request: {
    url: (params) => `${orgUnitsPath(params.customerId)}/${encodeOrgUnitPath(params.orgUnitPath)}`,
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    return { success: true, output: { orgUnit: mapOrgUnit(await readJson(response)) } }
  },

  outputs: {
    orgUnit: ORG_UNIT_OUTPUT,
  },
}
