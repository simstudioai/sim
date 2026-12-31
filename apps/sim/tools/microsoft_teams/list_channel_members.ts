import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftTeamsListMembersResponse,
  MicrosoftTeamsToolParams,
} from '@/tools/microsoft_teams/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listChannelMembersTool: ToolConfig<
  MicrosoftTeamsToolParams,
  MicrosoftTeamsListMembersResponse
> = {
  id: 'microsoft_teams_list_channel_members',
  name: 'List Microsoft Teams Channel Members',
  description: 'List all members of a Microsoft Teams channel',
  version: '1.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-teams',
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Microsoft Teams API',
    },
    teamId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the team (e.g., "12345678-abcd-1234-efgh-123456789012" - a GUID from team listings)',
    },
    channelId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the channel (e.g., "19:abc123def456@thread.tacv2" - from channel listings)',
    },
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the listing was successful' },
    members: { type: 'array', description: 'Array of channel members' },
    memberCount: { type: 'number', description: 'Total number of members' },
  },

  request: {
    url: (params) => {
      const teamId = params.teamId?.trim()
      const channelId = params.channelId?.trim()
      if (!teamId || !channelId) {
        throw new Error('Team ID and Channel ID are required')
      }
      return microsoftGraphUrl(
        `/v1.0/teams/${safeUrlPathSegment(teamId, 'Team ID')}/channels/${safeUrlPathSegment(channelId, 'Channel ID')}/members`
      )
    },
    method: 'GET',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }
      return {
        Authorization: `Bearer ${params.accessToken}`,
      }
    },
  },

  transformResponse: async (response: Response, params?: MicrosoftTeamsToolParams) => {
    const data = await response.json()

    const members = (data.value || []).map((member: any) => ({
      id: member.id || '',
      displayName: member.displayName || '',
      email: member.email || '',
      userId: member.userId || '',
      roles: member.roles || [],
    }))

    return {
      success: true,
      output: {
        members,
        memberCount: members.length,
        metadata: {
          teamId: params?.teamId || '',
          channelId: params?.channelId || '',
        },
      },
    }
  },
}
