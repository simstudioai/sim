import type { DiscordUpdateRoleParams, DiscordUpdateRoleResponse } from '@/tools/discord/types'
import { DISCORD_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const discordUpdateRoleTool: ToolConfig<DiscordUpdateRoleParams, DiscordUpdateRoleResponse> =
  {
    id: 'discord_update_role',
    name: 'Discord Update Role',
    description: 'Update a role in a Discord server',
    version: '1.0.0',
    effect: 'write',
    oauth: DISCORD_CREDENTIAL_OAUTH,

    params: {
      botToken: {
        type: 'string',
        required: true,
        visibility: 'user-only',
        description: 'The bot token for authentication',
      },
      serverId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'The Discord server ID (guild ID), e.g., 123456789012345678',
      },
      roleId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'The role ID to update, e.g., 123456789012345678',
      },
      name: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'The new name for the role',
      },
      color: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'RGB color value as integer',
      },
      hoist: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Whether to display role members separately',
      },
      mentionable: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Whether the role can be mentioned',
      },
    },

    request: {
      url: (params: DiscordUpdateRoleParams) => {
        return `https://discord.com/api/v10/guilds/${safeUrlPathSegment(params.serverId, 'serverId')}/roles/${safeUrlPathSegment(params.roleId, 'roleId')}`
      },
      method: 'PATCH',
      headers: (params) => ({
        'Content-Type': 'application/json',
        Authorization: `Bot ${params.botToken.trim()}`,
      }),
      body: (params: DiscordUpdateRoleParams) => {
        const body: Record<string, unknown> = {}
        if (params.name) body.name = params.name
        if (params.color != null && String(params.color).trim() !== '') {
          body.color = Number(params.color)
        }
        if (typeof params.hoist === 'boolean') body.hoist = params.hoist
        if (typeof params.mentionable === 'boolean') body.mentionable = params.mentionable
        return body
      },
    },

    transformResponse: async (response) => {
      const data = await response.json()
      return {
        success: true,
        output: {
          message: 'Role updated successfully',
          data,
        },
      }
    },

    outputs: {
      message: { type: 'string', description: 'Success or error message' },
      data: {
        type: 'object',
        description: 'Updated role data',
        properties: {
          id: { type: 'string', description: 'Role ID' },
          name: { type: 'string', description: 'Role name' },
          color: { type: 'number', description: 'Role color' },
        },
      },
    },
  }
