import { trace } from '@opentelemetry/api'
import { redactBoundParameters, toError } from '@sim/utils/errors'
import { asOrchestrationError } from '@/lib/core/orchestration/types'

export const COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE =
  'The operation failed due to a system error. Please retry.'

/**
 * Projects only caller-actionable application failures into Copilot-visible
 * content. Whenever the real cause is swallowed by the generic fallback, it is
 * recorded on the active span first — otherwise these failures are
 * undiagnosable from telemetry (the cause otherwise lives only in stdout logs
 * that do not ship anywhere queryable).
 */
export function messageForCopilotApplicationError(
  error: unknown,
  fallback = COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE
): string {
  const classified = asOrchestrationError(error)
  if (classified && classified.code !== 'internal') {
    return classified.message
  }
  trace.getActiveSpan()?.recordException(flattenErrorChain(error))
  return fallback
}

/**
 * Wrapper errors (Drizzle's "Failed query: <sql>") bury the actionable cause —
 * the Postgres constraint/violation — in `cause`. Join the chain so the span
 * exception carries the part an investigator actually needs.
 */
function flattenErrorChain(error: unknown): Error {
  const primary = toError(error)
  const parts = [primary.message]
  let cursor: unknown = primary.cause
  let depth = 0
  while (cursor && depth < 4) {
    parts.push(toError(cursor).message)
    cursor = toError(cursor).cause
    depth += 1
  }
  if (parts.length === 1 && !primary.message.includes('\nparams:')) return primary
  // A driver appends the query's bound values (customer data) to its message: keep them off the span.
  const flattened = new Error(parts.map(redactBoundParameters).join(' ← '))
  flattened.name = primary.name
  // The stack opens with the unredacted message; keep only what follows it, the frames.
  const header = `${primary.name}: ${primary.message}`
  if (primary.stack?.startsWith(header))
    flattened.stack = `${flattened.name}: ${flattened.message}${primary.stack.slice(header.length)}`
  return flattened
}
