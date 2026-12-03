/** Emails a person the connect link a workflow's connection request points them to. */
export const CONNECTION_REQUEST_EMAIL_EVENT = 'credential-group.connection-request-email'

export interface ConnectionRequestEmailPayload {
  enrollmentId: string
  workspaceId: string
  /** The requesting workflow; the email names it, read from the workflow record when sent. */
  workflowId: string
  providerName: string
  connectUrl: string
  /** A repeat request for an enrollment already asked for; its subject reads as a reminder. */
  reminder?: boolean
}
