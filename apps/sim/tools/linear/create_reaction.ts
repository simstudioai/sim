import type {
  LinearCreateReactionParams,
  LinearCreateReactionResponse,
  LinearReaction,
} from '@/tools/linear/types'
import { REACTION_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearCreateReactionTool: ToolConfig<
  LinearCreateReactionParams,
  LinearCreateReactionResponse
> = {
  id: 'linear_create_reaction',
  name: 'Linear Create Reaction',
  description:
    'Add an emoji reaction to a Linear issue, comment, project update, or initiative update',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    emoji: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Emoji name or Unicode emoji (e.g., eyes, +1, 🎉)',
    },
    issueId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Issue ID or identifier to react to. Provide exactly one target',
    },
    commentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comment ID to react to',
    },
    projectUpdateId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project update ID to react to',
    },
    initiativeUpdateId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Initiative update ID to react to',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => {
      const target = definedFields({
        issueId: params.issueId?.trim(),
        commentId: params.commentId?.trim(),
        projectUpdateId: params.projectUpdateId?.trim(),
        initiativeUpdateId: params.initiativeUpdateId?.trim(),
      })
      if (Object.keys(target).length !== 1)
        throw new Error(
          'Provide exactly one target: an issue, comment, project update, or initiative update'
        )
      return {
        query: `
          mutation CreateReaction($input: ReactionCreateInput!) {
            reactionCreate(input: $input) {
              success
              reaction {
                id
                emoji
                createdAt
                user { id name }
              }
            }
          }
        `,
        variables: { input: { emoji: params.emoji.trim(), ...target } },
      }
    },
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ reaction: LinearReaction }>(
      response,
      'reactionCreate',
      'Reaction creation was not successful'
    )
    return { success: true, output: { reaction: result.reaction } }
  },

  outputs: {
    reaction: {
      type: 'object',
      description: 'The reaction',
      properties: REACTION_OUTPUT_PROPERTIES,
    },
  },
}
