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
 * exception carries the part an investigator actually needs, without the
 * customer data a link can carry.
 */
function flattenErrorChain(error: unknown): Error {
  const primary = toError(error)
  const links: Error[] = []
  for (let link: unknown = primary; link && links.length < 5;) {
    const linkError = toError(link)
    if (links.includes(linkError)) break
    links.push(linkError)
    link = linkError.cause
  }
  const message = links.map(describeLink).join(' ← ')
  if (message === primary.message) return primary
  const flattened = new Error(message)
  flattened.name = primary.name
  // The stack opens with the unredacted message; keep only what follows it, the frames.
  const header = `${primary.name}: ${primary.message}`
  if (primary.stack?.startsWith(header))
    flattened.stack = `${flattened.name}: ${message}${primary.stack.slice(header.length)}`
  return flattened
}

/**
 * A Postgres server error can quote the offending value in its own message
 * (`invalid input syntax for type uuid: "<value>"`), so it is described by its
 * SQLSTATE and constraint instead. Other links lose only the bound values a
 * driver appends.
 */
function describeLink(link: Error): string {
  const fields = link as Error & Record<string, unknown>
  if (typeof fields.code === 'string' && typeof fields.severity === 'string') {
    const constraint = fields.constraint_name ?? fields.constraint
    return `${link.name} ${fields.code}${typeof constraint === 'string' ? ` (${constraint})` : ''}`
  }
  return redactBoundParameters(link.message)
}
