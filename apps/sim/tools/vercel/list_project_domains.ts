import { VERCEL_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  nextTimestampOutput,
  setTimestampPage,
  vercelTimestampPageParams,
} from '@/tools/vercel/pagination'
import type {
  VercelListProjectDomainsParams,
  VercelListProjectDomainsResponse,
} from '@/tools/vercel/types'

export const vercelListProjectDomainsTool: ToolConfig<
  VercelListProjectDomainsParams,
  VercelListProjectDomainsResponse
> = {
  id: 'vercel_list_project_domains',
  name: 'Vercel List Project Domains',
  description: 'List all domains for a Vercel project',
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
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of domains to return (max 100)',
    },
    target: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return domains for this target: production or preview',
    },
    verified: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return verified (true) or unverified (false) domains',
    },
    ...vercelTimestampPageParams('domains'),
  },

  request: {
    url: (params: VercelListProjectDomainsParams) => {
      const query = new URLSearchParams()
      if (params.teamId) query.set('teamId', params.teamId.trim())
      if (params.slug) query.set('slug', params.slug.trim())
      if (params.limit) query.set('limit', String(params.limit))
      if (params.target) query.set('target', params.target)
      if (params.verified != null) query.set('verified', String(params.verified))
      setTimestampPage(query, params)
      const qs = query.toString()
      return `https://api.vercel.com/v9/projects/${safeUrlPathSegment(params.projectId, 'projectId')}/domains${qs ? `?${qs}` : ''}`
    },
    method: 'GET',
    headers: (params: VercelListProjectDomainsParams) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const domains = (data.domains ?? []).map(
      (d: {
        name: string
        apexName: string
        projectId: string
        redirect: string | null
        redirectStatusCode: number | null
        verified: boolean
        gitBranch: string | null
        customEnvironmentId?: string | null
        verification?: unknown[]
        createdAt: number
        updatedAt: number
      }) => ({
        name: d.name,
        apexName: d.apexName,
        projectId: d.projectId,
        redirect: d.redirect ?? null,
        redirectStatusCode: d.redirectStatusCode ?? null,
        verified: d.verified,
        gitBranch: d.gitBranch ?? null,
        customEnvironmentId: d.customEnvironmentId ?? null,
        verification: d.verification ?? [],
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
      })
    )
    return {
      success: true,
      output: {
        domains,
        count: domains.length,
        hasMore: data.pagination?.next != null,
        nextTimestamp: data.pagination?.next ?? null,
      },
    }
  },

  outputs: {
    domains: {
      type: 'array',
      description: 'List of project domains',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Domain name' },
          apexName: { type: 'string', description: 'Apex domain name' },
          projectId: { type: 'string', description: 'Project ID the domain belongs to' },
          redirect: { type: 'string', description: 'Redirect target', optional: true },
          redirectStatusCode: {
            type: 'number',
            description: 'Redirect status code',
            optional: true,
          },
          verified: { type: 'boolean', description: 'Whether the domain is verified' },
          gitBranch: { type: 'string', description: 'Git branch for the domain', optional: true },
          customEnvironmentId: {
            type: 'string',
            description: 'Custom environment the domain is linked to',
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
      },
    },
    count: { type: 'number', description: 'Number of domains returned' },
    hasMore: { type: 'boolean', description: 'Whether more domains are available' },
    nextTimestamp: nextTimestampOutput('domains'),
  },
}
