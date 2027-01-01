import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelRemoveTeamMemberParams,
  VercelRemoveTeamMemberResponse,
} from '@/tools/vercel/types'

export const vercelRemoveTeamMemberTool: ToolConfig<
  VercelRemoveTeamMemberParams,
  VercelRemoveTeamMemberResponse
> = {
  id: 'vercel_remove_team_member',
  name: 'Vercel Remove Team Member',
  description: 'Remove a member from a Vercel team, dismiss an access request, or leave the team',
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
      description: 'User ID of the member to remove',
    },
  },

  request: {
    url: (params: VercelRemoveTeamMemberParams) =>
      `https://api.vercel.com/v1/teams/${safeUrlPathSegment(params.teamId, 'teamId')}/members/${safeUrlPathSegment(params.uid, 'uid')}`,
    method: 'DELETE',
    headers: (params: VercelRemoveTeamMemberParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        id: data.id,
        removed: true,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'ID of the team' },
    removed: { type: 'boolean', description: 'Whether the member was removed' },
  },
}
