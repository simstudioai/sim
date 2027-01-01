import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelGetEdgeConfigItemParams,
  VercelGetEdgeConfigItemResponse,
} from '@/tools/vercel/types'

export const vercelGetEdgeConfigItemTool: ToolConfig<
  VercelGetEdgeConfigItemParams,
  VercelGetEdgeConfigItemResponse
> = {
  id: 'vercel_get_edge_config_item',
  name: 'Vercel Get Edge Config Item',
  description: 'Get a single item from an Edge Config store by its key',
  version: '1.0.0',
  effect: 'read',
  oauth: VERCEL_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Vercel Access Token',
    },
    edgeConfigId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Edge Config ID',
    },
    itemKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Key of the item to read',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team ID to scope the request',
    },
    slug: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team slug to scope the request (alternative to teamId)',
    },
  },

  request: {
    url: (params: VercelGetEdgeConfigItemParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      const edgeConfigId = safeUrlPathSegment(params.edgeConfigId, 'edgeConfigId')
      const itemKey = safeUrlPathSegment(params.itemKey, 'itemKey')
      return `https://api.vercel.com/v1/global-config/${edgeConfigId}/item/${itemKey}${qs ? `?${qs}` : ''}`
    },
    method: 'GET',
    headers: (params: VercelGetEdgeConfigItemParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response, params?: VercelGetEdgeConfigItemParams) => {
    // Vercel answers 204 with no body when the key does not exist.
    if (response.status === 204) {
      return {
        success: true,
        output: {
          exists: false,
          key: String(params?.itemKey ?? '').trim(),
          value: null,
          description: null,
          edgeConfigId: String(params?.edgeConfigId ?? '').trim(),
          createdAt: null,
          updatedAt: null,
        },
      }
    }
    const data = await response.json()
    return {
      success: true,
      output: {
        exists: true,
        key: data.key,
        value: data.value ?? null,
        description: data.description ?? null,
        edgeConfigId: data.edgeConfigId,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
      },
    }
  },

  outputs: {
    exists: { type: 'boolean', description: 'Whether the key exists in the Edge Config' },
    key: { type: 'string', description: 'Item key' },
    value: {
      type: 'json',
      description: 'Item value (any JSON value); null when the key does not exist',
      nullable: true,
    },
    description: { type: 'string', description: 'Item description', nullable: true },
    edgeConfigId: { type: 'string', description: 'Parent Edge Config ID' },
    createdAt: {
      type: 'number',
      description: 'Creation timestamp; null when the key does not exist',
      nullable: true,
    },
    updatedAt: {
      type: 'number',
      description: 'Last update timestamp; null when the key does not exist',
      nullable: true,
    },
  },
}
