import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminOrgUnitResponse,
  type GoogleWorkspaceAdminUpdateOrgUnitParams,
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

export const updateOrgUnitTool: ToolConfig<
  GoogleWorkspaceAdminUpdateOrgUnitParams,
  GoogleWorkspaceAdminOrgUnitResponse
> = {
  id: 'google_workspace_admin_update_org_unit',
  name: 'Google Workspace Update Org Unit',
  description:
    'Rename an organizational unit, change its description, or move it under another parent. Fields left blank are unchanged',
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
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name',
    },
    parentOrgUnitPath: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Path of the new parent org unit, to move it',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New description',
    },
  },

  request: {
    url: (params) => `${orgUnitsPath(params.customerId)}/${encodeOrgUnitPath(params.orgUnitPath)}`,
    method: 'PATCH',
    headers: adminHeaders,
    body: (params) => {
      const name = params.name?.trim()
      const parentOrgUnitPath = params.parentOrgUnitPath?.trim()
      const description = params.description?.trim()
      if (!name && !parentOrgUnitPath && !description) {
        throw new Error('Set a new name, parent, or description')
      }
      return {
        ...(name ? { name } : {}),
        ...(parentOrgUnitPath ? { parentOrgUnitPath } : {}),
        ...(description ? { description } : {}),
      }
    },
  },

  transformResponse: async (response) => {
    return { success: true, output: { orgUnit: mapOrgUnit(await readJson(response)) } }
  },

  outputs: {
    orgUnit: ORG_UNIT_OUTPUT,
  },
}
