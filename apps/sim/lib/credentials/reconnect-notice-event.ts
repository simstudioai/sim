/** Emails owners that a connected account stopped working, with a link to reconnect it. */
export const CONNECTION_RECONNECT_NOTICE_EVENT = 'credentials.connection-reconnect-notice'

/**
 * The connections that just broke: managed connections moved to `needs_reauth`, or personal accounts
 * whose refresh token the provider revoked. The handler re-reads each one and emails only those
 * still broken and not yet announced.
 */
export interface ConnectionReconnectNoticePayload {
  /** `managed`: credential ids of managed OAuth and MCP connections. `account`: account ids. */
  kind: 'managed' | 'account'
  ids: string[]
}
