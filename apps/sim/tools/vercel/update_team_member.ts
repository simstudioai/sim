import { parseJsonParam } from '@/tools/shared/json-param'
import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelUpdateTeamMemberParams,
  VercelUpdateTeamMemberResponse,
} from '@/tools/vercel/types'

export const vercelUpdateTeamMemberTool: ToolConfig<
  VercelUpdateTeamMemberParams,
  VercelUpdateTeamMemberResponse
> = {
  id: 'vercel_update_team_member',
  name: 'Vercel Update Team Member',
  description:
    "Change a Vercel team member's team or project roles, or confirm a user who requested access. Requires an OWNER token",
  version: '1.0.0',
  effect: 'write',
  oauth: VERCEL_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Vercel Access Token',
    },
    teamId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The team ID',
    },
    uid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID of the team member',
    },
    role: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New team role: OWNER, MEMBER, DEVELOPER, SECURITY, BILLING, VIEWER, VIEWER_FOR_PLUS, or CONTRIBUTOR',
    },
    confirmed: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Set to true to accept a user who requested access to the team',
    },
    projects: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Project roles to set, e.g. [{"projectId":"prj_123","role":"PROJECT_DEVELOPER"}]. Roles: ADMIN, PROJECT_VIEWER, PROJECT_DEVELOPER; null removes the project role',
    },
  },

  request: {
    url: (params: VercelUpdateTeamMemberParams) =>
      `https://api.vercel.com/v1/teams/${safeUrlPathSegment(params.teamId, 'teamId')}/members/${safeUrlPathSegment(params.uid, 'uid')}`,
    method: 'PATCH',
    headers: (params: VercelUpdateTeamMemberParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params: VercelUpdateTeamMemberParams) => {
      const body: Record<string, unknown> = {}
      if (params.role) body.role = params.role.trim().toUpperCase()
      // Vercel only accepts `true` here: confirming is one-way.
      if (params.confirmed === true) body.confirmed = true
      const projects = parseJsonParam(params.projects, 'projects')
      if (projects !== undefined) body.projects = projects
      if (Object.keys(body).length === 0) {
        throw new Error('Provide a role, project roles, or set confirmed to true')
      }
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        id: data.id,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'ID of the team' },
  },
}
