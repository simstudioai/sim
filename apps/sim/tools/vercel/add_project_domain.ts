import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  VercelAddProjectDomainParams,
  VercelAddProjectDomainResponse,
} from '@/tools/vercel/types'

export const vercelAddProjectDomainTool: ToolConfig<
  VercelAddProjectDomainParams,
  VercelAddProjectDomainResponse
> = {
  id: 'vercel_add_project_domain',
  name: 'Vercel Add Project Domain',
  description: 'Add a domain to a Vercel project',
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
      description: 'Domain name to add',
    },
    customEnvironmentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the custom environment to link the domain to',
    },
    redirect: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Target domain for redirect',
    },
    redirectStatusCode: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'HTTP status code for redirect (301, 302, 307, 308)',
    },
    gitBranch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Git branch to link the domain to',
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
    url: (params: VercelAddProjectDomainParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      const qs = query.toString()
      return `https://api.vercel.com/v10/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/domains${qs ? `?${qs}` : ''}`
    },
    method: 'POST',
    headers: (params: VercelAddProjectDomainParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params: VercelAddProjectDomainParams) => {
      const body: Record<string, unknown> = { name: params.domain.trim() }
      if (params.redirect) body.redirect = params.redirect.trim()
      if (params.redirectStatusCode) body.redirectStatusCode = params.redirectStatusCode
      if (params.gitBranch) body.gitBranch = params.gitBranch.trim()
      if (params.customEnvironmentId) {
        body.customEnvironmentId = params.customEnvironmentId.trim()
      }
      return body
    },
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
        gitBranch: data.gitBranch ?? null,
        customEnvironmentId: data.customEnvironmentId ?? null,
        redirect: data.redirect ?? null,
        redirectStatusCode: data.redirectStatusCode ?? null,
        verification: data.verification ?? [],
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
      },
    }
  },

  outputs: {
    name: { type: 'string', description: 'Domain name' },
    apexName: { type: 'string', description: 'Apex domain name' },
    projectId: { type: 'string', description: 'Project ID the domain belongs to' },
    verified: { type: 'boolean', description: 'Whether the domain is verified' },
    gitBranch: { type: 'string', description: 'Git branch for the domain', optional: true },
    customEnvironmentId: {
      type: 'string',
      description: 'Custom environment the domain is linked to',
      optional: true,
    },
    redirect: { type: 'string', description: 'Redirect target domain', optional: true },
    redirectStatusCode: {
      type: 'number',
      description: 'HTTP status code for redirect (301, 302, 307, 308)',
      optional: true,
    },
    verification: {
      type: 'array',
      description: 'Domain verification challenges (type, domain, value, reason)',
      optional: true,
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'Challenge type' },
          domain: { type: 'string', description: 'Domain to add the record to' },
          value: { type: 'string', description: 'Expected record value' },
          reason: { type: 'string', description: 'Why verification is needed' },
        },
      },
    },
    createdAt: { type: 'number', description: 'Creation timestamp' },
    updatedAt: { type: 'number', description: 'Last updated timestamp' },
  },
}
