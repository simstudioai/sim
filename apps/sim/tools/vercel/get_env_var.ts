import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type { VercelGetEnvVarParams, VercelGetEnvVarResponse } from '@/tools/vercel/types'

export const vercelGetEnvVarTool: ToolConfig<VercelGetEnvVarParams, VercelGetEnvVarResponse> = {
  id: 'vercel_get_env_var',
  name: 'Vercel Get Environment Variable',
  description:
    'Get one environment variable of a Vercel project, with its decrypted value where Vercel allows it',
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
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID or name',
    },
    envId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Environment variable ID',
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
    url: (params: VercelGetEnvVarParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v1/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/env/${safeUrlPathSegment(params.envId, 'envId')}${qs ? `?${qs}` : ''}`
    },
    method: 'GET',
    headers: (params: VercelGetEnvVarParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const target: unknown = data.target
    return {
      success: true,
      output: {
        id: data.id ?? null,
        key: data.key,
        value: data.value ?? null,
        decrypted: data.decrypted ?? null,
        type: data.type,
        target: Array.isArray(target) ? target : typeof target === 'string' ? [target] : [],
        gitBranch: data.gitBranch ?? null,
        comment: data.comment ?? null,
        createdAt: data.createdAt ?? null,
        updatedAt: data.updatedAt ?? null,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Environment variable ID', optional: true },
    key: { type: 'string', description: 'Variable name' },
    value: {
      type: 'string',
      description: 'Variable value; null when Vercel does not return it (e.g. sensitive variables)',
      optional: true,
    },
    decrypted: {
      type: 'boolean',
      description: 'Whether the returned value is decrypted',
      optional: true,
    },
    type: {
      type: 'string',
      description: 'Variable type: system, encrypted, plain, sensitive, or secret',
    },
    target: {
      type: 'array',
      description: 'Target environments (production, preview, development)',
      items: { type: 'string', description: 'Target environment' },
    },
    gitBranch: { type: 'string', description: 'Git branch filter', optional: true },
    comment: { type: 'string', description: 'Comment on the variable', optional: true },
    createdAt: { type: 'number', description: 'Creation timestamp', optional: true },
    updatedAt: { type: 'number', description: 'Last updated timestamp', optional: true },
  },
}
