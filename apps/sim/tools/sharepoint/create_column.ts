import type { SharepointCreateColumnResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { cleanODataMetadata, optionalTrim, siteListUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

function parseColumnDefinition(value: unknown): Record<string, unknown> {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('columnDefinition must be a JSON object')
  }
  const definition = parsed as Record<string, unknown>
  if (typeof definition.name !== 'string' || !definition.name.trim()) {
    throw new Error('columnDefinition must include a name')
  }
  return definition
}

export const createColumnTool: ToolConfig<SharepointToolParams, SharepointCreateColumnResponse> = {
  id: 'sharepoint_create_column',
  name: 'Add SharePoint List Column',
  description: 'Add a column to a SharePoint list',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'sharepoint',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the SharePoint API',
    },
    siteId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The ID of the SharePoint site. Defaults to the root site',
    },
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the list',
    },
    columnDefinition: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Microsoft Graph columnDefinition. Example: {"name":"Status","text":{}} or {"name":"Amount","number":{"decimalPlaces":"two"}}',
    },
  },

  request: {
    url: (params) => `${siteListUrl(optionalTrim(params.siteId) || 'root', params.listId)}/columns`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => parseColumnDefinition(params.columnDefinition),
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    return { success: true, output: { column: cleanODataMetadata(data) } }
  },

  outputs: {
    column: {
      type: 'object',
      description: 'The created column (id, name, displayName and its type facet)',
    },
  },
}
