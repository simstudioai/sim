import type {
  LinearArchiveInitiativeParams,
  LinearArchiveInitiativeResponse,
} from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearArchiveInitiativeTool: ToolConfig<
  LinearArchiveInitiativeParams,
  LinearArchiveInitiativeResponse
> = {
  id: 'linear_archive_initiative',
  name: 'Linear Archive Initiative',
  description: 'Archive a Linear initiative',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    initiativeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Initiative ID to archive',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation ArchiveInitiative($id: String!) {
            initiativeArchive(id: $id) { success }
          }
        `,
      variables: { id: params.initiativeId.trim() },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'initiativeArchive',
      'Initiative archival was not successful'
    )
    return {
      success: true,
      output: { success: result.success, initiativeId: params?.initiativeId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    initiativeId: { type: 'string', description: 'ID of the archived initiative' },
  },
}
