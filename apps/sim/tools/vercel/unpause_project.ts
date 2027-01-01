import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type { VercelUnpauseProjectParams, VercelUnpauseProjectResponse } from '@/tools/vercel/types'

export const vercelUnpauseProjectTool: ToolConfig<
  VercelUnpauseProjectParams,
  VercelUnpauseProjectResponse
> = {
  id: 'vercel_unpause_project',
  name: 'Vercel Unpause Project',
  description: 'Unpause a Vercel project',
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
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID or name',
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
    url: (params: VercelUnpauseProjectParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v1/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/unpause${qs ? `?${qs}` : ''}`
    },
    method: 'POST',
    headers: (params: VercelUnpauseProjectParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (_response: Response, params?: VercelUnpauseProjectParams) => {
    return {
      success: true,
      output: {
        id: params?.projectId?.trim() ?? null,
        name: null,
        paused: false,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'The project ID the request was made for' },
    name: {
      type: 'string',
      description: 'Always null: this endpoint returns no body. Use Get Project for the name',
      optional: true,
    },
    paused: { type: 'boolean', description: 'Whether the project is paused' },
  },
}
