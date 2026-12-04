import { credentialGroupEnrollment } from '@sim/db/schema'
import { and, eq, inArray, isNotNull, isNull, type SQL } from 'drizzle-orm'

/** Emails a person the connect link a workflow's connection request points them to. */
export const CONNECTION_REQUEST_EMAIL_EVENT = 'credential-group.connection-request-email'

export interface ConnectionRequestEmailPayload {
  enrollmentId: string
  /**
   * The requesting workflow; the email names it, read when sent from the workflow record in the
   * group's organization.
   */
  workflowId: string
  providerName: string
  connectUrl: string
  /** A repeat request for an enrollment already asked for; its subject reads as a reminder. */
  reminder?: boolean
}

/**
 * An enrollment that is still a workflow's open request: unbound, never revoked, and not taken
 * over by an admin's invitation (which clears `requestedByWorkflowId`).
 */
export function pendingWorkflowRequestCondition(enrollmentId: string): SQL | undefined {
  return and(
    eq(credentialGroupEnrollment.id, enrollmentId),
    inArray(credentialGroupEnrollment.status, ['invited', 'delivery_failed']),
    isNull(credentialGroupEnrollment.userId),
    isNotNull(credentialGroupEnrollment.requestedByWorkflowId)
  )
}
