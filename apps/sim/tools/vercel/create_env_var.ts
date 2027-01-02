import { splitList } from '@/tools/shared/list'
import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type { VercelCreateEnvVarParams, VercelCreateEnvVarResponse } from '@/tools/vercel/types'

export const vercelCreateEnvVarTool: ToolConfig<
  VercelCreateEnvVarParams,
  VercelCreateEnvVarResponse
> = {
  id: 'vercel_create_env_var',
  name: 'Vercel Create Environment Variable',
  description: 'Create an environment variable for a Vercel project',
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
    key: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Environment variable name',
    },
    value: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Environment variable value',
    },
    target: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated list of target environments (production, preview, development)',
    },
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Variable type: system, encrypted, plain, or sensitive (default: plain)',
    },
    gitBranch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Git branch to associate with the variable (requires target to include preview)',
    },
    comment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comment to add context to the variable (max 500 characters)',
    },
    upsert: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'If the variable already exists, update its value instead of failing',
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
    url: (params: VercelCreateEnvVarParams) => {
      const query = new URLSearchParams()
      if (params.upsert) query.set('upsert', 'true')
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v10/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/env${qs ? `?${qs}` : ''}`
    },
    method: 'POST',
    headers: (params: VercelCreateEnvVarParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params: VercelCreateEnvVarParams) => {
      const body: Record<string, unknown> = {
        key: params.key,
        value: params.value,
        target: splitList(params.target),
        type: params.type || 'plain',
      }
      if (params.gitBranch) body.gitBranch = params.gitBranch
      if (params.comment) body.comment = params.comment
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const env = Array.isArray(data.created) ? data.created[0] : data.created
    if (!env) {
      // Vercel answers 201 even when the variable was rejected, listing the reason in `failed`.
      const failure = Array.isArray(data.failed) ? data.failed[0]?.error : undefined
      throw new Error(
        failure?.message ?? 'Vercel did not create the environment variable and gave no reason'
      )
    }
    return {
      success: true,
      output: {
        id: env.id,
        key: env.key,
        value: env.value ?? '',
        type: env.type ?? 'plain',
        target: env.target ?? [],
        gitBranch: env.gitBranch ?? null,
        comment: env.comment ?? null,
        createdAt: env.createdAt ?? null,
        updatedAt: env.updatedAt ?? null,
      },
    }
  },

  outputs: {
    id: {
      type: 'string',
      description: 'Environment variable ID',
    },
    key: {
      type: 'string',
      description: 'Variable name',
    },
    value: {
      type: 'string',
      description: 'Variable value',
    },
    type: {
      type: 'string',
      description: 'Variable type (secret, system, encrypted, plain, sensitive)',
    },
    target: {
      type: 'array',
      description: 'Target environments',
      items: { type: 'string', description: 'Environment name' },
    },
    gitBranch: {
      type: 'string',
      description: 'Git branch filter',
      optional: true,
    },
    comment: {
      type: 'string',
      description: 'Comment providing context for the variable',
      optional: true,
    },
    createdAt: { type: 'number', description: 'Creation timestamp', optional: true },
    updatedAt: { type: 'number', description: 'Last update timestamp', optional: true },
  },
}
