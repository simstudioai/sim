import type {
  MicrosoftTeamsChannelResponse,
  MicrosoftTeamsCreateChannelParams,
} from '@/tools/microsoft_teams/types'
import type { InternalToolConfig } from '@/tools/types'

export const createChannelTool: InternalToolConfig<
  MicrosoftTeamsCreateChannelParams,
  MicrosoftTeamsChannelResponse
> = {
  id: 'microsoft_teams_create_channel',
  name: 'Create Microsoft Teams Channel',
  description:
    'Create a standard or private channel in a team. You become the owner of a private channel.',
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
    displayName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Channel name (up to 50 characters)',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Channel description',
    },
    membershipType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Channel type: "standard" (default, visible to the whole team) or "private"',
    },
  },

  outputs: {
    teamId: { type: 'string', description: 'ID of the team' },
    channelId: { type: 'string', description: 'ID of the created channel' },
    displayName: { type: 'string', description: 'Channel name' },
    description: { type: 'string', description: 'Channel description', optional: true },
    membershipType: { type: 'string', description: 'Channel type: standard or private' },
    webUrl: { type: 'string', description: 'Link to the channel in Teams', optional: true },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      teamId: params.teamId,
      displayName: params.displayName,
      description: params.description ?? null,
      membershipType: params.membershipType ?? null,
    }),
  },
  transformResponse: async (response) => {
    const data = await response.json()
    if (!data.success) throw new Error(data.error || 'Failed to create Teams channel')
    return data
  },
}
