import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  SharepointSearchHit,
  SharepointSearchResponse,
  SharepointToolParams,
} from '@/tools/sharepoint/types'
import { oneOf, optionalInteger, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/** The SharePoint entity types `/search/query` accepts. */
const SHAREPOINT_ENTITY_TYPES = ['driveItem', 'listItem', 'list', 'site', 'drive'] as const

/** The searchRequest page documents 500 as the maximum page size. */
const MAX_SEARCH_PAGE_SIZE = 500

function parseEntityTypes(value: unknown): string[] {
  const requested = (optionalTrim(value) ?? 'driveItem')
    .split(',')
    .map((type) => type.trim())
    .filter(Boolean)
  return requested.map(
    (type) => oneOf(type, SHAREPOINT_ENTITY_TYPES, 'entityTypes') ?? SHAREPOINT_ENTITY_TYPES[0]
  )
}

export const searchTool: ToolConfig<SharepointToolParams, SharepointSearchResponse> = {
  id: 'sharepoint_search',
  name: 'Search SharePoint',
  description:
    'Search across every SharePoint site the account can access for files, list items, lists, sites or libraries',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'sharepoint',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the SharePoint API',
    },
    searchText: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Keyword Query Language (KQL) search text. Example: budget filetype:xlsx',
    },
    entityTypes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated types to search: driveItem, listItem, list, site, drive. Defaults to driveItem',
    },
    from: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zero-based offset of the first result, for paging. Defaults to 0',
    },
    size: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to return (1-500). Defaults to 25',
    },
    region: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Data location to search, such as NAM or EUR. Required by Microsoft Graph only for app-only (service account) connections',
    },
  },

  request: {
    url: () => microsoftGraphUrl('/v1.0/search/query'),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => {
      const queryString = optionalTrim(params.searchText)
      if (!queryString) throw new Error('searchText must be provided')
      const from = optionalInteger(params.from, 'from', { min: 0 })
      const size = optionalInteger(params.size, 'size', { min: 1, max: MAX_SEARCH_PAGE_SIZE })
      const region = optionalTrim(params.region)
      return {
        requests: [
          {
            entityTypes: parseEntityTypes(params.entityTypes),
            query: { queryString },
            ...(from !== undefined ? { from } : {}),
            ...(size ? { size } : {}),
            ...(region ? { region } : {}),
          },
        ],
      }
    },
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    const responses = Array.isArray(data.value) ? (data.value as Record<string, unknown>[]) : []
    const containers = responses.flatMap((entry) =>
      Array.isArray(entry.hitsContainers) ? (entry.hitsContainers as Record<string, unknown>[]) : []
    )
    const hits: SharepointSearchHit[] = containers.flatMap((container) =>
      Array.isArray(container.hits)
        ? (container.hits as Record<string, unknown>[]).map((hit) => ({
            hitId: hit.hitId as string | undefined,
            rank: hit.rank as number | undefined,
            summary: hit.summary as string | undefined,
            resource: (hit.resource as Record<string, unknown> | undefined) ?? {},
          }))
        : []
    )
    return {
      success: true,
      output: {
        hits,
        total: containers.reduce(
          (sum, container) => sum + (typeof container.total === 'number' ? container.total : 0),
          0
        ),
        moreResultsAvailable: containers.some(
          (container) => container.moreResultsAvailable === true
        ),
      },
    }
  },

  outputs: {
    hits: {
      type: 'array',
      description: 'Search results in rank order',
      items: {
        type: 'object',
        properties: {
          hitId: { type: 'string', description: 'ID of the matched resource' },
          rank: { type: 'number', description: 'Rank of the result' },
          summary: { type: 'string', description: 'Snippet with matched terms highlighted' },
          resource: {
            type: 'object',
            description: 'The matched driveItem, listItem, list, site or drive',
          },
        },
      },
    },
    total: { type: 'number', description: 'Estimated total number of matches' },
    moreResultsAvailable: {
      type: 'boolean',
      description: 'Whether more results exist past this page (request again with a larger from)',
    },
  },
}
