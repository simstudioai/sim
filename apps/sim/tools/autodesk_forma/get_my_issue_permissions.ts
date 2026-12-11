import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { FORMA_ISSUES_REGION_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaIssueUserProfileResponse,
  AutodeskFormaProjectUserParams,
} from '@/tools/autodesk_forma/types'
import { formaProjectUrl, issuesHeaders, mapIssueUserProfile } from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaGetMyIssuePermissionsTool: ToolConfig<
  AutodeskFormaProjectUserParams,
  AutodeskFormaIssueUserProfileResponse
> = {
  id: 'autodesk_forma_get_my_issue_permissions',
  name: 'Autodesk Forma Get My Issue Permissions',
  description:
    'Get what the signed-in user may do with issues in an Autodesk Construction Cloud project, including the statuses a new issue can take. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
  },

  request: {
    url: (params) => formaProjectUrl('/construction/issues/v1', params.projectId, '/users/me'),
    method: 'GET',
    headers: (params) => issuesHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapIssueUserProfile(data) }
  },

  outputs: {
    id: { type: 'string', description: 'Autodesk ID of the user', nullable: true },
    isProjectAdmin: {
      type: 'boolean',
      description: 'Whether the user is a project admin',
      nullable: true,
    },
    permissionLevels: {
      type: 'array',
      description:
        'Issue permission levels: create, read, write (create+read is Full visibility; all three is Manage issues)',
      items: { type: 'string' },
    },
    newIssue: {
      type: 'object',
      description: 'What the user may set on a new issue; null when the user cannot create issues',
      nullable: true,
      properties: {
        permittedStatuses: {
          type: 'array',
          description: 'Statuses a new issue can take',
          items: { type: 'string' },
        },
        permittedAttributes: {
          type: 'array',
          description: 'Fields the user may set on a new issue',
          items: { type: 'string' },
        },
        permittedActions: {
          type: 'array',
          description: 'Actions the user may take (e.g., assign_all, assign_same_company, delete)',
          items: { type: 'string' },
        },
      },
    },
  },
}
