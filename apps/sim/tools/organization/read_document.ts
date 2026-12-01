import type {
  OrganizationReadDocumentParams,
  OrganizationToolResponse,
} from '@/tools/organization/types'
import { organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

function documentIdList(value: OrganizationReadDocumentParams['documentIds']): unknown {
  if (typeof value !== 'string') return value
  const ids = value
    .split(/[\n,]/)
    .map((id) => id.trim())
    .filter(Boolean)
  return ids.length ? ids : undefined
}

export const organizationReadDocumentTool: InternalToolConfig<
  OrganizationReadDocumentParams,
  OrganizationToolResponse
> = {
  id: 'organization_read_document',
  name: 'Organization Read Document',
  description:
    'Read live documents by the documentId Organization Search returned, or by a link to the item in its source, as the person running the workflow. Access is checked again on every read. When hasMore is true, pass next.startChunkIndex and next.startOffset with the same documentId to continue.',
  version: '1.0.0',
  effect: 'read',

  params: {
    documentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'A documentId returned by search, or a link to the document in its source.',
    },
    documentIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Up to 10 document IDs or links to read together. Use instead of documentId.',
      items: { type: 'string' },
      minItems: 1,
      maxItems: 10,
    },
    startChunkIndex: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'next.startChunkIndex from a prior read, to continue it.',
    },
    startOffset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'next.startOffset from a prior read, to continue it.',
    },
  },

  operation: {
    secretProvenance: { response: { incomplete: 'reject' } },
    input: (params) =>
      presentFields({
        documentId: params.documentId,
        documentIds: documentIdList(params.documentIds),
        startChunkIndex: params.startChunkIndex,
        startOffset: params.startOffset,
      }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    documentId: { type: 'string', description: 'The document read' },
    title: { type: 'string', description: 'Document title' },
    citationUrl: { type: 'string', description: 'Link to the document in its source' },
    chunks: { type: 'array', description: 'The text read, with its offsets' },
    hasMore: { type: 'boolean', description: 'Whether more of the document remains' },
    next: { type: 'json', description: 'Where to continue reading, when hasMore is true' },
    documents: {
      type: 'array',
      description: 'Each document of a documentIds read, or its error',
    },
  },
}
