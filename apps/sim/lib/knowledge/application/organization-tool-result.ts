import { OrchestrationError } from '@/lib/core/orchestration/types'
import { projectResolvedSecretModelJsonContent } from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const MAX_RESULT_BYTES = 1024 * 1024

/** The result as JSON, refused over the size every surface allows. */
function encodeWithinLimit(value: unknown): string {
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text) > MAX_RESULT_BYTES) {
    throw new OrchestrationError(
      'payload_too_large',
      'Result is too large. Ask a narrower question, or request fewer results or a smaller page.'
    )
  }
  return text
}

/**
 * An organization tool's result as it may leave Sim: its resolved secrets projected out, and within
 * the size every surface allows. Refuses a result it cannot vouch for rather than returning part of it.
 */
export function projectOrganizationToolResult<T>(
  value: T,
  registry: ResolvedSecretTraceRegistry
): { value: T; text: string } {
  if (!registry.isComplete()) {
    throw new OrchestrationError(
      'unavailable',
      'Document secret provenance is unavailable. The content cannot be returned safely.'
    )
  }
  encodeWithinLimit(value)
  const projected = projectResolvedSecretModelJsonContent(value, registry)
  if (!projected.safe) {
    throw new OrchestrationError('internal', 'This result could not be returned safely.')
  }
  return { value: projected.value as T, text: encodeWithinLimit(projected.value) }
}
