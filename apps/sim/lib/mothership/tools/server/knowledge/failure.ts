import { markFailureKind } from '@/lib/core/errors/failure-log'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * Attributes a refusal the asker can fix (a link, account, permission or argument the knowledge
 * tool cannot use) to them, so `logFailureOnce` logs it at info. Anything else stays
 * unattributed: a provider read error, a deadline or an unexplained error can also be Sim's own.
 */
export function attributeKnowledgeFailure(error: unknown): unknown {
  return error instanceof OrchestrationError &&
    error.code !== 'internal' &&
    error.code !== 'unavailable'
    ? markFailureKind(error, 'user')
    : error
}
