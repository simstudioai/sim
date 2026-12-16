import { OrchestrationError } from '@/lib/core/orchestration/types'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const MAX_RESULT_BYTES = 1024 * 1024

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
  const projected = projectResolvedSecretModelContent(value, registry, MAX_RESULT_BYTES)
  if (!projected.safe) {
    throw new OrchestrationError(
      'payload_too_large',
      'This result cannot be safely returned. Try a smaller result page.'
    )
  }
  const text = JSON.stringify(projected.value)
  if (Buffer.byteLength(text) > MAX_RESULT_BYTES) {
    throw new OrchestrationError(
      'payload_too_large',
      'Result is too large. Request fewer results or a smaller page.'
    )
  }
  return { value: projected.value as T, text }
}
