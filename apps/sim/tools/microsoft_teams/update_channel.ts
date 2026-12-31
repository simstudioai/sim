import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftTeamsChannelResponse,
  MicrosoftTeamsUpdateChannelParams,
} from '@/tools/microsoft_teams/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateChannelTool: ToolConfig<
  MicrosoftTeamsUpdateChannelParams,
  MicrosoftTeamsChannelResponse
> = {
  id: 'microsoft_teams_update_channel',
  name: 'Update Microsoft Teams Channel',
  description: "Rename a channel or change its description. A channel's type can't be changed.",
  version: '1.0',
  effect: 'write',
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
    displayName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New channel name (up to 50 characters)',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New channel description',
    },
  },

  outputs: {
    teamId: { type: 'string', description: 'ID of the team' },
    channelId: { type: 'string', description: 'ID of the updated channel' },
    updated: { type: 'boolean', description: 'Whether the channel was updated' },
  },

  request: {
    url: (params) => {
      const teamId = params.teamId?.trim()
      const channelId = params.channelId?.trim()
      if (!teamId || !channelId) throw new Error('Team ID and Channel ID are required')
      return microsoftGraphUrl(
        `/v1.0/teams/${safeUrlPathSegment(teamId, 'Team ID')}/channels/${safeUrlPathSegment(channelId, 'Channel ID')}`
      )
    },
    method: 'PATCH',
    headers: (params) => {
      if (!params.accessToken) throw new Error('Access token is required')
      return {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }
    },
    body: (params) => {
      const displayName = params.displayName?.trim()
      const description = params.description?.trim()
      if (!displayName && !description) {
        throw new Error('Provide a new channel name or description')
      }
      if (displayName && displayName.length > 50) {
        throw new Error('Channel name must be 50 characters or fewer')
      }
      return {
        ...(displayName ? { displayName } : {}),
        ...(description ? { description } : {}),
      }
    },
  },

  transformResponse: async (_response: Response, params?: MicrosoftTeamsUpdateChannelParams) => ({
    success: true,
    output: {
      teamId: params?.teamId?.trim() ?? '',
      channelId: params?.channelId?.trim() ?? '',
      updated: true,
    },
  }),
}
