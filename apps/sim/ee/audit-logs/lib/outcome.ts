import { AuditAction } from '@sim/audit'
import { isRecordLike } from '@sim/utils/object'

export type AuditOutcome = 'success' | 'failure' | 'denied'

/**
 * Actions that record Sim refusing someone. Not every `rejected` action is one: a person rejecting
 * an invitation did what they set out to do.
 */
const DENIED_ACTIONS = new Set<string>([
  AuditAction.ACCESS_DENIED,
  AuditAction.API_KEY_REJECTED,
  AuditAction.AUTH_REFRESH_TOKEN_REUSED,
  AuditAction.SCIM_CREDENTIAL_REJECTED,
  AuditAction.WEBHOOK_REQUEST_REJECTED,
])

/** What entries store in `metadata.outcome` or `metadata.status`; any other value says nothing. */
const RECORDED_OUTCOMES = new Map<unknown, AuditOutcome>([
  ['success', 'success'],
  ['succeeded', 'success'],
  ['failure', 'failure'],
  ['failed', 'failure'],
  ['error', 'failure'],
  ['denied', 'denied'],
])

/** Whether what an entry records succeeded, failed, or was refused. */
export function auditOutcome(entry: { action: string; metadata: unknown }): AuditOutcome {
  if (DENIED_ACTIONS.has(entry.action)) return 'denied'
  const metadata = isRecordLike(entry.metadata) ? entry.metadata : {}
  return (
    RECORDED_OUTCOMES.get(metadata.outcome) ??
    RECORDED_OUTCOMES.get(metadata.status) ??
    (/[._]failed$/.test(entry.action) ? 'failure' : 'success')
  )
}
