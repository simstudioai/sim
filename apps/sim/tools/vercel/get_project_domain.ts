import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelGetProjectDomainParams,
  VercelGetProjectDomainResponse,
} from '@/tools/vercel/types'

export const vercelGetProjectDomainTool: ToolConfig<
  VercelGetProjectDomainParams,
  VercelGetProjectDomainResponse
> = {
  id: 'vercel_get_project_domain',
  name: 'Vercel Get Project Domain',
  description: 'Get a domain on a Vercel project, including its verification status and challenges',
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
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The project domain name',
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
    url: (params: VercelGetProjectDomainParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v9/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/domains/${safeUrlPathSegment(params.domain, 'domain')}${qs ? `?${qs}` : ''}`
    },
    method: 'GET',
    headers: (params: VercelGetProjectDomainParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        name: data.name,
        apexName: data.apexName,
        projectId: data.projectId,
        verified: data.verified,
        redirect: data.redirect ?? null,
        redirectStatusCode: data.redirectStatusCode ?? null,
        gitBranch: data.gitBranch ?? null,
        customEnvironmentId: data.customEnvironmentId ?? null,
        verification: data.verification ?? [],
        createdAt: data.createdAt ?? null,
        updatedAt: data.updatedAt ?? null,
      },
    }
  },

  outputs: {
    name: { type: 'string', description: 'Domain name' },
    apexName: { type: 'string', description: 'Apex domain name' },
    projectId: { type: 'string', description: 'Project ID the domain belongs to' },
    verified: { type: 'boolean', description: 'Whether the domain is verified for the project' },
    redirect: { type: 'string', description: 'Redirect target domain', optional: true },
    redirectStatusCode: {
      type: 'number',
      description: 'HTTP status code for redirect (301, 302, 307, 308)',
      optional: true,
    },
    gitBranch: { type: 'string', description: 'Git branch for the domain', optional: true },
    customEnvironmentId: {
      type: 'string',
      description: 'Custom environment the domain is linked to',
      optional: true,
    },
    verification: {
      type: 'array',
      description: 'Verification challenges, one of which must be completed to verify the domain',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'Verification type (e.g. TXT)' },
          domain: { type: 'string', description: 'Domain for the verification record' },
          value: { type: 'string', description: 'Verification value' },
          reason: { type: 'string', description: 'Reason for verification' },
        },
      },
    },
    createdAt: { type: 'number', description: 'Creation timestamp', optional: true },
    updatedAt: { type: 'number', description: 'Last updated timestamp', optional: true },
  },
}
