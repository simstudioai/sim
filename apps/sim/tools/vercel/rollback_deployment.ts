import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelRollbackDeploymentParams,
  VercelRollbackDeploymentResponse,
} from '@/tools/vercel/types'

export const vercelRollbackDeploymentTool: ToolConfig<
  VercelRollbackDeploymentParams,
  VercelRollbackDeploymentResponse
> = {
  id: 'vercel_rollback_deployment',
  name: 'Vercel Rollback Deployment',
  description:
    'Instantly roll back production traffic to a previous production deployment, without a rebuild',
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
      description: 'Project ID',
    },
    deploymentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the previous production deployment to roll back to',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reason for the rollback',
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
    url: (params: VercelRollbackDeploymentParams) => {
      const query = new URLSearchParams()
      if (params.description) query.set('description', params.description)
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v1/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/rollback/${safeUrlPathSegment(params.deploymentId, 'deploymentId')}${qs ? `?${qs}` : ''}`
    },
    method: 'POST',
    headers: (params: VercelRollbackDeploymentParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (_response: Response, params?: VercelRollbackDeploymentParams) => {
    return {
      success: true,
      output: {
        rolledBack: true,
        deploymentId: params?.deploymentId != null ? String(params.deploymentId).trim() : null,
      },
    }
  },

  outputs: {
    rolledBack: {
      type: 'boolean',
      description: 'Whether Vercel accepted the rollback request',
    },
    deploymentId: {
      type: 'string',
      description: 'The deployment production traffic now points to',
    },
  },
}
