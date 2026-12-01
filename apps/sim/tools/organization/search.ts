import {
  searchWorkspaceInputFieldsSchema,
  workspaceSearchFiltersSchema,
} from '@/lib/api/contracts/mothership-assistant-tools'
import type { OrganizationSearchParams, OrganizationToolResponse } from '@/tools/organization/types'
import { documentIdList, organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

const searchFields = searchWorkspaceInputFieldsSchema.shape
const filters = workspaceSearchFiltersSchema.shape

/** Searches the organization's sources as the run's person, as the Search MCP `search` tool does. */
export const organizationSearchTool: InternalToolConfig<
  OrganizationSearchParams,
  OrganizationToolResponse
> = {
  id: 'organization_search',
  name: 'Organization Search',
  description:
    'Search the organization’s connected sources through their live APIs, as the person running the workflow and within the admin’s source settings. Results carry a passage around their match. Inspect live.accounts for provider status and continuation cursors (a true flag on an account, such as moreBelow, means the live.notes sentence under that key applies to it), and live.guidance for query syntax. Results are candidates, not proof of complete coverage. When a passage does not answer the question, use Read Document with the exact returned documentId, and cite citationUrl. Results are returned to the workflow and appear in its run logs, which other workspace members can read.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: searchFields.query.description,
    },
    source: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: filters.source.description,
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: filters.startDate.description,
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: filters.endDate.description,
    },
    modifiedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: filters.modifiedAfter.description,
    },
    modifiedBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: filters.modifiedBefore.description,
    },
    documentIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: filters.documentIds.description,
      items: { type: 'string' },
      minItems: 1,
      maxItems: 20,
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: filters.sortBy.description,
    },
    involving: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: searchFields.involving.description,
    },
    nativeQueries: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: searchFields.nativeQueries.description,
      items: { type: 'object' },
    },
    topK: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: searchFields.topK.description,
    },
  },

  operation: {
    modelInput: {
      mode: 'private-provenance',
      inputPaths: () =>
        (['query', 'source', 'involving', 'nativeQueries', 'documentIds'] as const).map((field) => [
          field,
        ]),
    },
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
