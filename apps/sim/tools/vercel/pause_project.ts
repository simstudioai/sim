import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type { VercelPauseProjectParams, VercelPauseProjectResponse } from '@/tools/vercel/types'

export const vercelPauseProjectTool: ToolConfig<
  VercelPauseProjectParams,
  VercelPauseProjectResponse
> = {
  id: 'vercel_pause_project',
  name: 'Vercel Pause Project',
  description: 'Pause a Vercel project',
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
    url: (params: VercelPauseProjectParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v1/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/pause${qs ? `?${qs}` : ''}`
    },
    method: 'POST',
    headers: (params: VercelPauseProjectParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (_response: Response, params?: VercelPauseProjectParams) => {
    return {
      success: true,
      output: {
        id: params?.projectId?.trim() ?? null,
        name: null,
        paused: true,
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
