import { type ErrorResponseId, RATE_LIMIT_HEADERS } from '@/lib/api/contracts/v2/openapi/shared'
import type { OpenApiOperationMetadata, OpenApiSuccessMetadata } from '@/lib/api/openapi/types'

/**
 * Shared pieces of the knowledge OpenAPI document.
 *
 * The document is composed from three modules — knowledge bases and documents,
 * chunks, and tag definitions — and every operation in all three has to publish
 * the same tag and the same rate-limit headers. Holding the helper here rather
 * than in one of the modules keeps the composition acyclic.
 */

export const KNOWLEDGE_WORKSPACE_ID = 'a91c4b2e-6d3f-4e8a-b5c7-0d9e2f1a8c64'

export function knowledgeOperation(
  operation: Omit<OpenApiOperationMetadata, 'tags' | 'success' | 'errors'> & {
    errors: readonly ErrorResponseId[]
    success: OpenApiSuccessMetadata
  }
): OpenApiOperationMetadata {
  return {
    ...operation,
    tags: ['Knowledge Bases'],
    success: {
      ...operation.success,
      headers: [...(operation.success.headers ?? []), ...RATE_LIMIT_HEADERS],
    },
  }
}
