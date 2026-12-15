import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminMessageResponse,
  type GoogleWorkspaceAdminOrgUnitParams,
  MESSAGE_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  encodeOrgUnitPath,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  orgUnitsPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const deleteOrgUnitTool: ToolConfig<
  GoogleWorkspaceAdminOrgUnitParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_delete_org_unit',
  name: 'Google Workspace Delete Org Unit',
  description: 'Delete an organizational unit',
  version: '1.0.0',
  effect: 'write',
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
    method: 'DELETE',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'Org unit deleted' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
