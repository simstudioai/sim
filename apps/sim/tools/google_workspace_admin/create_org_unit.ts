import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminCreateOrgUnitParams,
  type GoogleWorkspaceAdminOrgUnitResponse,
  ORG_UNIT_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapOrgUnit,
  orgUnitsPath,
  readJson,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const createOrgUnitTool: ToolConfig<
  GoogleWorkspaceAdminCreateOrgUnitParams,
  GoogleWorkspaceAdminOrgUnitResponse
> = {
  id: 'google_workspace_admin_create_org_unit',
  name: 'Google Workspace Create Org Unit',
  description: 'Create an organizational unit under a parent org unit',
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
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the new org unit',
    },
    parentOrgUnitPath: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Path of the parent org unit, such as / for the top level or /Sales',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Description of the org unit',
    },
  },

  request: {
    url: (params) => orgUnitsPath(params.customerId),
    method: 'POST',
    headers: adminHeaders,
    body: (params) => {
      const description = params.description?.trim()
      return {
        name: params.name.trim(),
        parentOrgUnitPath: params.parentOrgUnitPath.trim(),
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
