import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelListDeploymentAliasesParams,
  VercelListDeploymentAliasesResponse,
} from '@/tools/vercel/types'

interface VercelDeploymentAliasPayload {
  uid?: string
  alias?: string
  created?: string
  redirect?: string | null
}

export const vercelListDeploymentAliasesTool: ToolConfig<
  VercelListDeploymentAliasesParams,
  VercelListDeploymentAliasesResponse
> = {
  id: 'vercel_list_deployment_aliases',
  name: 'Vercel List Deployment Aliases',
  description: 'List the aliases assigned to a Vercel deployment',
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
    deploymentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The deployment ID to list aliases for',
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
    url: (params: VercelListDeploymentAliasesParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v2/deployments/${safeUrlPathSegment(params.deploymentId, 'deploymentId')}/aliases${qs ? `?${qs}` : ''}`
    },
    method: 'GET',
    headers: (params: VercelListDeploymentAliasesParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const raw: VercelDeploymentAliasPayload[] = Array.isArray(data.aliases) ? data.aliases : []
    const aliases = raw.map((a) => ({
      uid: a.uid ?? null,
      alias: a.alias ?? null,
      created: a.created ?? null,
      redirect: a.redirect ?? null,
    }))
    return {
      success: true,
      output: {
        aliases,
        count: aliases.length,
      },
    }
  },

  outputs: {
    aliases: {
      type: 'array',
      description: 'Aliases assigned to the deployment',
      items: {
        type: 'object',
        properties: {
          uid: { type: 'string', description: 'Alias ID' },
          alias: { type: 'string', description: 'Alias hostname' },
          created: { type: 'string', description: 'Creation date (ISO 8601)' },
          redirect: {
            type: 'string',
            description: 'Redirect target domain, when the alias is a redirect',
            optional: true,
          },
        },
      },
    },
    count: { type: 'number', description: 'Number of aliases returned' },
  },
}
