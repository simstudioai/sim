import { parseJsonParam } from '@/tools/shared/json-param'
import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import type {
  VercelCreateDeploymentParams,
  VercelCreateDeploymentResponse,
} from '@/tools/vercel/types'

export const vercelCreateDeploymentTool: ToolConfig<
  VercelCreateDeploymentParams,
  VercelCreateDeploymentResponse
> = {
  id: 'vercel_create_deployment',
  name: 'Vercel Create Deployment',
  description: 'Create a new deployment or redeploy an existing one',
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
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project name for the deployment',
    },
    project: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project ID (overrides name for project lookup)',
    },
    deploymentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Existing deployment ID to redeploy',
    },
    target: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Target environment: production, staging, or a custom environment identifier',
    },
    gitSource: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON string defining the Git source to deploy, e.g. {"type":"github","org":"owner","repo":"repo","ref":"main"}, {"type":"gitlab","projectId":123,"ref":"main"}, or {"type":"bitbucket","owner":"owner","slug":"repo","ref":"main"}',
    },
    customEnvironmentSlugOrId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Slug or ID of a custom environment to deploy to, overriding target',
    },
    withLatestCommit: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When redeploying (deploymentId set), deploy the latest commit of the branch instead of the original commit',
    },
    meta: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Metadata key-value pairs to attach to the deployment (e.g. {"source":"sim"}); values must be strings',
    },
    projectSettings: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Project settings for this deployment, e.g. {"framework":"nextjs","buildCommand":"npm run build"}. Required for the first deployment of a project without settings',
    },
    forceNew: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Forces a new deployment even if there is a previous similar deployment (0 or 1)',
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
    url: (params: VercelCreateDeploymentParams) => {
      const query = new URLSearchParams()
      if (params.forceNew) query.set('forceNew', params.forceNew)
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v13/deployments${qs ? `?${qs}` : ''}`
    },
    method: 'POST',
    headers: (params: VercelCreateDeploymentParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params: VercelCreateDeploymentParams) => {
      const body: Record<string, any> = {
        name: params.name.trim(),
      }
      if (params.project) body.project = params.project.trim()
      if (params.deploymentId) body.deploymentId = params.deploymentId.trim()
      if (params.target) body.target = params.target
      if (params.customEnvironmentSlugOrId) {
        body.customEnvironmentSlugOrId = params.customEnvironmentSlugOrId.trim()
      }
      if (params.withLatestCommit != null) body.withLatestCommit = params.withLatestCommit
      const meta = parseJsonParam(params.meta, 'meta')
      if (meta !== undefined) body.meta = meta
      const projectSettings = parseJsonParam(params.projectSettings, 'projectSettings')
      if (projectSettings !== undefined) body.projectSettings = projectSettings
      const gitSource = parseJsonParam(params.gitSource, 'gitSource')
      if (gitSource !== undefined) body.gitSource = gitSource
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        id: data.id,
        name: data.name,
        url: data.url ?? '',
        readyState: data.readyState ?? 'QUEUED',
        projectId: data.projectId ?? '',
        createdAt: data.createdAt ?? data.created,
        alias: data.alias ?? [],
        target: data.target ?? null,
        inspectorUrl: data.inspectorUrl ?? '',
        errorCode: data.errorCode ?? null,
        errorMessage: data.errorMessage ?? null,
        aliasAssigned: data.aliasAssigned ?? null,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Deployment ID' },
    name: { type: 'string', description: 'Deployment name' },
    url: { type: 'string', description: 'Unique deployment URL' },
    readyState: {
      type: 'string',
      description:
        'Deployment ready state: QUEUED, BUILDING, ERROR, INITIALIZING, READY, CANCELED, BLOCKED',
    },
    projectId: { type: 'string', description: 'Associated project ID' },
    createdAt: { type: 'number', description: 'Creation timestamp in milliseconds' },
    alias: {
      type: 'array',
      description: 'Assigned aliases',
      items: { type: 'string', description: 'Alias domain' },
    },
    target: { type: 'string', description: 'Target environment', optional: true },
    inspectorUrl: { type: 'string', description: 'Vercel inspector URL' },
    errorCode: { type: 'string', description: 'Deployment error code', optional: true },
    errorMessage: { type: 'string', description: 'Deployment error message', optional: true },
    aliasAssigned: {
      type: 'boolean',
      description: 'Whether the alias has been assigned',
      optional: true,
    },
  },
}
