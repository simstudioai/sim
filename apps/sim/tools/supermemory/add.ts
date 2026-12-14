import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { SupermemoryAddParams, SupermemoryAddResponse } from '@/tools/supermemory/types'
import {
  parseSupermemoryMetadata,
  supermemoryDocumentId,
  supermemoryHeaders,
  supermemoryNamespaceParams,
  supermemoryNamespaceUrl,
  supermemoryOAuth,
} from '@/tools/supermemory/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Adds content to a namespace. Supermemory extracts memories from it in the background.
 * @see https://supermemory.ai/docs/ingestion/add-memories
 */
export const supermemoryAddTool: ToolConfig<SupermemoryAddParams, SupermemoryAddResponse> = {
  id: 'supermemory_add',
  name: 'Supermemory Add Memory',
  description:
    'Add text, a conversation, or a URL to a Supermemory namespace. Supermemory turns it into memories in the background. Reuse a document ID to add new information to the same document.',
  version: '1.0.0',
  effect: 'write',
  oauth: supermemoryOAuth,
  errorExtractor: ErrorExtractorId.SUPERMEMORY_ERRORS,
  params: {
    ...supermemoryNamespaceParams,
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Content to remember: plain text, a conversation transcript, or a URL to a page Supermemory can read',
    },
    documentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Your own ID for this content, such as a conversation ID (up to 255 characters). Reusing an ID adds the new content to that document instead of creating another.',
    },
    metadata: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Key-value pairs stored on the document and its memories, such as {"source": "slack"}. Values can be strings, numbers, booleans, or arrays of strings.',
    },
    dreaming: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'Processing mode: dynamic (default) groups related documents before forming memories; instant processes this document on its own right away and bills one extra operation',
    },
  },
  request: {
    modelInput: {
      mode: 'project',
      select: (params) => ({ content: params.content }),
    },
    url: (params) => supermemoryNamespaceUrl(params.namespace, 'document'),
    method: 'POST',
    headers: (params) => supermemoryHeaders(params.accessToken),
    body: (params) => {
      const id = supermemoryDocumentId(params.documentId)
      const metadata = parseSupermemoryMetadata(params.metadata)
      return {
        content: params.content,
        ...(id ? { id } : {}),
        ...(metadata ? { metadata } : {}),
        ...(params.dreaming ? { dreaming: params.dreaming } : {}),
      }
    },
  },
  dryRunOutput: (params) => ({
    id: supermemoryDocumentId(params.documentId) ?? dryRunId('document'),
  }),
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        id: toStringOrNull(data.id) ?? '',
        status: toStringOrNull(data.status) ?? 'unknown',
      },
    }
  },
  outputs: {
    id: {
      type: 'string',
      description: 'Document ID, the same as the document ID you sent when you set one',
    },
    status: {
      type: 'string',
      description:
        'Processing state after the request: queued when new work was queued, otherwise the current state (extracting, chunking, embedding, indexing, done, failed, or unknown)',
    },
  },
}
