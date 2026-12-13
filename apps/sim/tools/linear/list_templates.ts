import type {
  LinearListTemplatesParams,
  LinearListTemplatesResponse,
  LinearTemplate,
} from '@/tools/linear/types'
import { TEMPLATE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import {
  linearFilter,
  linearHeaders,
  linearPage,
  matchesId,
  readLinearField,
} from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListTemplatesTool: ToolConfig<
  LinearListTemplatesParams,
  LinearListTemplatesResponse
> = {
  id: 'linear_list_templates',
  name: 'Linear List Templates',
  description: 'List Linear issue, project, and document templates',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    templateType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only templates of this type: issue, project, or document',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only templates of this team ID',
    },
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of templates to return (default: 50, max: 250)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query ListTemplates($filter: TemplateFilter, $first: Int) {
            templateSearch(filter: $filter, first: $first) {
              id
              name
              description
              type
              createdAt
              updatedAt
              team { id name }
            }
          }
        `,
      variables: {
        filter: linearFilter({
          type: params.templateType ? { eq: params.templateType } : undefined,
          team: matchesId(params.teamId),
        }),
        first: linearPage(params).first,
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearTemplate[]>(
      response,
      'templateSearch',
      'Failed to list templates'
    )
    return { success: true, output: { templates: result } }
  },

  outputs: {
    templates: {
      type: 'array',
      description: 'Templates',
      items: { type: 'object', properties: TEMPLATE_OUTPUT_PROPERTIES },
    },
  },
}
