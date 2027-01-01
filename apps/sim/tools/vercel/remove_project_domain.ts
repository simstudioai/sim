import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelRemoveProjectDomainParams,
  VercelRemoveProjectDomainResponse,
} from '@/tools/vercel/types'

export const vercelRemoveProjectDomainTool: ToolConfig<
  VercelRemoveProjectDomainParams,
  VercelRemoveProjectDomainResponse
> = {
  id: 'vercel_remove_project_domain',
  name: 'Vercel Remove Project Domain',
  description: 'Remove a domain from a Vercel project',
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
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Domain name to remove',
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
    removeRedirects: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also remove every project domain that redirects to this domain',
    },
  },

  request: {
    url: (params: VercelRemoveProjectDomainParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v9/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/domains/${safeUrlPathSegment(params.domain, 'domain')}${qs ? `?${qs}` : ''}`
    },
    method: 'DELETE',
    headers: (params: VercelRemoveProjectDomainParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params: VercelRemoveProjectDomainParams) =>
      params.removeRedirects != null ? { removeRedirects: params.removeRedirects } : undefined,
  },

  transformResponse: async () => {
    return {
      success: true,
      output: {
        deleted: true,
      },
    }
  },

  outputs: {
    deleted: { type: 'boolean', description: 'Whether the domain was successfully removed' },
  },
}
