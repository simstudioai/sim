import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import { vercelFrameworkValue } from '@/tools/vercel/framework'
import type { VercelUpdateProjectParams, VercelUpdateProjectResponse } from '@/tools/vercel/types'

export const vercelUpdateProjectTool: ToolConfig<
  VercelUpdateProjectParams,
  VercelUpdateProjectResponse
> = {
  id: 'vercel_update_project',
  name: 'Vercel Update Project',
  description: 'Update an existing Vercel project',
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
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New project name',
    },
    framework: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Project framework (e.g. nextjs, remix, vite). Use "other" for the Other preset with no framework detection',
    },
    buildCommand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom build command',
    },
    outputDirectory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom output directory',
    },
    installCommand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom install command',
    },
    rootDirectory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subdirectory of the repository the project lives in (for monorepos)',
    },
    nodeVersion: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Node.js version to use (e.g. 22.x, 20.x, 18.x)',
    },
    devCommand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom dev server command',
    },
    commandForIgnoringBuildStep: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Command that decides whether to skip a build (exit code 0 skips, 1 builds), e.g. git diff --quiet HEAD^ HEAD ./',
    },
    serverlessFunctionRegion: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Region to deploy Vercel Functions in (e.g. iad1, sfo1, fra1)',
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
    url: (params: VercelUpdateProjectParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v9/projects/${safeUrlPathSegment(params.projectId, 'projectId')}${qs ? `?${qs}` : ''}`
    },
    method: 'PATCH',
    headers: (params: VercelUpdateProjectParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params: VercelUpdateProjectParams) => {
      const body: Record<string, unknown> = {}
      if (params.name) body.name = params.name.trim()
      if (params.framework) body.framework = vercelFrameworkValue(params.framework)
      if (params.buildCommand) body.buildCommand = params.buildCommand.trim()
      if (params.outputDirectory) body.outputDirectory = params.outputDirectory.trim()
      if (params.installCommand) body.installCommand = params.installCommand.trim()
      if (params.rootDirectory) body.rootDirectory = params.rootDirectory.trim()
      if (params.nodeVersion) body.nodeVersion = params.nodeVersion.trim()
      if (params.devCommand) body.devCommand = params.devCommand.trim()
      if (params.commandForIgnoringBuildStep) {
        body.commandForIgnoringBuildStep = params.commandForIgnoringBuildStep.trim()
      }
      if (params.serverlessFunctionRegion) {
        body.serverlessFunctionRegion = params.serverlessFunctionRegion.trim()
      }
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
        framework: data.framework ?? null,
        updatedAt: data.updatedAt,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Project ID' },
    name: { type: 'string', description: 'Project name' },
    framework: { type: 'string', description: 'Project framework', optional: true },
    updatedAt: { type: 'number', description: 'Last updated timestamp' },
  },
}
