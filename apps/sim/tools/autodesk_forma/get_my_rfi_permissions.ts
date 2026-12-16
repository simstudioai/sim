import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { RFI_CREATE_PERMISSIONS_OUTPUT } from '@/tools/autodesk_forma/outputs'
import { FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaProjectUserParams,
  AutodeskFormaRfiUserProfileResponse,
} from '@/tools/autodesk_forma/types'
import { formaProjectUrl, mapRfiUserProfile, userApiHeaders } from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaGetMyRfiPermissionsTool: ToolConfig<
  AutodeskFormaProjectUserParams,
  AutodeskFormaRfiUserProfileResponse
> = {
  id: 'autodesk_forma_get_my_rfi_permissions',
  name: 'Autodesk Forma Get My RFI Permissions',
  description:
    'Get the signed-in user RFI role and workflow in an Autodesk Construction Cloud project, and the statuses, required fields, and allowed assignees for creating an RFI. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_PROJECT_PARAMS,
  },

  request: {
    url: (params) => formaProjectUrl('/construction/rfis/v3', params.projectId, '/users/me'),
    method: 'GET',
    headers: (params) => userApiHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapRfiUserProfile(data) }
  },

  outputs: {
    user: {
      type: 'object',
      description: 'The signed-in user',
      nullable: true,
      properties: {
        id: { type: 'string', description: 'Autodesk ID', optional: true, nullable: true },
        name: { type: 'string', description: 'Name', optional: true, nullable: true },
        role: {
          type: 'string',
          description: 'Project role: project_user or project_admin',
          optional: true,
          nullable: true,
        },
      },
    },
    workflow: {
      type: 'object',
      description: 'The user RFI workflow roles and the project workflow type',
      nullable: true,
      properties: {
        type: {
          type: 'string',
          description: 'Workflow type: US (one reviewer) or EU (two reviewers)',
          optional: true,
          nullable: true,
        },
        roles: {
          type: 'array',
          description:
            'Workflow roles: projectSC (creator), projectGC (manager), projectCoordinator, projectReviewer',
          items: { type: 'string' },
        },
      },
    },
    defaultRfiType: {
      type: 'string',
      description: 'ID of the project default RFI type',
      nullable: true,
    },
    createRfi: RFI_CREATE_PERMISSIONS_OUTPUT,
  },
}
