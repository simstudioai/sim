import { markFailureKind } from '@/lib/core/errors/failure-log'
import { OrchestrationError, type OrchestrationErrorCode } from '@/lib/core/orchestration/types'

/**
 * Codes that mean the asker can act: a document or link they can't reach, arguments to fix, or a
 * connection to reconnect. `forbidden` is left out: here it also means a disabled feature or a
 * Sim invariant (a missing user subject, a delegation that may not run), which must stay loud.
 */
const ASKER_FIXABLE_CODES = new Set<OrchestrationErrorCode>([
  'not_found',
  'validation',
  'unauthorized',
])

/**
 * Attributes a refusal the asker can fix to them, so `logFailureOnce` logs it at info. Anything
 * else stays unattributed: a provider read error, a deadline or an unexplained error can also be
 * Sim's own.
 */
export function attributeKnowledgeFailure(error: unknown): unknown {
  return error instanceof OrchestrationError && ASKER_FIXABLE_CODES.has(error.code)
    ? markFailureKind(error, 'user')
    : error
}
