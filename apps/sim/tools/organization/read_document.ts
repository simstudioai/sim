import { readLiveDocumentMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import type {
  OrganizationReadDocumentParams,
  OrganizationToolResponse,
} from '@/tools/organization/types'
import { documentIdList, organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

const readFields = readLiveDocumentMcpSchema.shape

/** Reads documents a search returned, as the run's person, as the Search MCP `read_document` tool does. */
export const organizationReadDocumentTool: InternalToolConfig<
  OrganizationReadDocumentParams,
  OrganizationToolResponse
> = {
  id: 'organization_read_document',
  name: 'Organization Read Document',
  description:
    'Read live documents by the documentId Organization Search returned, or by a link to the item in its source, as the person running the workflow. Access and the admin’s source settings are checked again on every read. When a document’s hasMore is true, pass its next.startChunkIndex and next.startOffset with the same documentId to continue. Cite citationUrl. Results are returned to the workflow and appear in its run logs, which other workspace members can read.',
  version: '1.0.0',
  effect: 'read',

  params: {
    documentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: readFields.documentId.unwrap().description,
    },
    documentIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: readFields.documentIds.description,
      items: { type: 'string' },
      minItems: 1,
      maxItems: 10,
    },
    startChunkIndex: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: readFields.startChunkIndex.description,
    },
    startOffset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: readFields.startOffset.description,
    },
  },

  operation: {
    modelInput: {
      mode: 'private-provenance',
      inputPaths: () => (['documentId', 'documentIds'] as const).map((field) => [field]),
    },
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
