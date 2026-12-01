import type { OrganizationSearchParams, OrganizationToolResponse } from '@/tools/organization/types'
import { documentIdList, organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

/** Searches the organization's sources as the run's person, as the Search MCP `search` tool does. */
export const organizationSearchTool: InternalToolConfig<
  OrganizationSearchParams,
  OrganizationToolResponse
> = {
  id: 'organization_search',
  name: 'Organization Search',
  description:
    'Search the organization’s connected sources through their live APIs, as the person running the workflow and within the admin’s source settings. Results carry a passage around their match; use Read Document with a returned documentId for more, and cite citationUrl.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Search terms. May be empty for a listing bounded by startDate/endDate or sorted newest or oldest.',
    },
    source: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this source, such as slack, jira, confluence, google_drive or gitlab.',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Inclusive lower date bound, an ISO datetime with its timezone offset.',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Exclusive upper date bound, an ISO datetime with its timezone offset.',
    },
    modifiedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only documents modified after this ISO datetime.',
    },
    modifiedBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only documents modified before this ISO datetime.',
    },
    documentIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only these documents, by the documentId a search returned (up to 20).',
      items: { type: 'string' },
      minItems: 1,
      maxItems: 20,
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'relevance (default), newest, or oldest.',
    },
    involving: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only items this person acted on: "me" (the person running the workflow) or a colleague’s email address.',
    },
    nativeQueries: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Queries in a provider’s own language ({ provider, query, accountId?, kind?, cursor? }), written from the live.guidance a search returns. To read an account’s next page, repeat the query its live.accounts entry names by queryIndex, with that entry’s nextCursor as cursor.',
      items: { type: 'object' },
    },
    topK: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum results, from 1 to 50.',
    },
  },

  operation: {
    modelInput: { mode: 'private-provenance', inputPaths: () => [['query']] },
    secretProvenance: { response: { incomplete: 'reject' } },
    input: (params) =>
      presentFields({
        query: params.query ?? '',
        source: params.source,
        startDate: params.startDate,
        endDate: params.endDate,
        modifiedAfter: params.modifiedAfter,
        modifiedBefore: params.modifiedBefore,
        documentIds: documentIdList(params.documentIds),
        sortBy: params.sortBy,
        involving: params.involving,
        nativeQueries: params.nativeQueries,
        topK: params.topK,
      }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    results: {
      type: 'array',
      description:
        'Matching documents: documentId, title, citationUrl, sourceDate, connectorType, author, and a content passage',
    },
    retrieval: { type: 'json', description: 'Whether retrieval was complete or partial' },
    live: {
      type: 'json',
      description: 'Per-account search status, continuation cursors, and provider query guidance',
    },
  },
}
