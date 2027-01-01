import { parseJsonParam } from '@/tools/shared/json-param'
import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelInviteTeamMemberParams,
  VercelInviteTeamMemberResponse,
} from '@/tools/vercel/types'

export const vercelInviteTeamMemberTool: ToolConfig<
  VercelInviteTeamMemberParams,
  VercelInviteTeamMemberResponse
> = {
  id: 'vercel_invite_team_member',
  name: 'Vercel Invite Team Member',
  description: 'Invite a user to a Vercel team by email. Requires an OWNER token',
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
      description: 'The team ID to invite the user to',
    },
    email: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email address of the user to invite',
    },
    role: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Team role: OWNER, MEMBER, DEVELOPER, SECURITY, BILLING, VIEWER, VIEWER_FOR_PLUS, or CONTRIBUTOR (default VIEWER)',
    },
    projects: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Project roles to grant, e.g. [{"projectId":"prj_123","role":"PROJECT_DEVELOPER"}]. Roles: ADMIN, PROJECT_VIEWER, PROJECT_DEVELOPER, PROJECT_GUEST',
    },
  },

  request: {
    url: (params: VercelInviteTeamMemberParams) =>
      `https://api.vercel.com/v2/teams/${safeUrlPathSegment(params.teamId, 'teamId')}/members`,
    method: 'POST',
    headers: (params: VercelInviteTeamMemberParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params: VercelInviteTeamMemberParams) => {
      const invite: Record<string, unknown> = { email: params.email.trim() }
      if (params.role) invite.role = params.role.trim().toUpperCase()
      const projects = parseJsonParam(params.projects, 'projects')
      if (projects !== undefined) invite.projects = projects
      // The endpoint takes a list of invites; this tool sends one.
      return JSON.stringify([invite])
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        uid: data.uid,
        username: data.username,
        email: data.email,
        role: data.role,
        teamRoles: data.teamRoles ?? [],
        teamPermissions: data.teamPermissions ?? [],
      },
    }
  },

  outputs: {
    uid: { type: 'string', description: 'ID of the invited user' },
    username: { type: 'string', description: 'Username of the invited user' },
    email: { type: 'string', description: 'Email of the invited user' },
    role: { type: 'string', description: 'Role used for the invitation' },
    teamRoles: {
      type: 'array',
      description: 'Team roles of the user',
      items: { type: 'string', description: 'Team role' },
    },
    teamPermissions: {
      type: 'array',
      description: 'Team permissions of the user',
      items: { type: 'string', description: 'Team permission' },
    },
  },
}
