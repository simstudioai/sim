/**
 * Stable code for an OAuth credential whose provider revoked its grant, or whose saved tokens no
 * longer open. Its owner reconnecting restores it, so surfaces present it as "reconnect" rather
 * than a failure.
 */
export const OAUTH_CREDENTIAL_REVOKED = 'OAUTH_CREDENTIAL_REVOKED'

/**
 * An OAuth credential the provider has revoked (`invalid_grant` and kin). User-actionable, not a
 * fault of ours: catchers log it at WARN and tell the user to reconnect. Dependency-free so the
 * tool executor can recognize it without importing the credential service.
 */
export class CredentialRevokedError extends Error {
  constructor(
    message: string,
    readonly provider?: { providerId: string; errorCode: string }
  ) {
    super(message)
    this.name = 'CredentialRevokedError'
  }
}

/**
 * An OAuth credential whose saved tokens do not open, so only reconnecting it gives a run a token.
 * Kept apart from {@link CredentialRevokedError}, whose catchers turn triggers off for good: the
 * cause may be a deployment key that is put back, which makes the same tokens readable again.
 */
export class CredentialUnreadableError extends Error {
  constructor(readonly providerId: string) {
    super(`The saved ${providerId} connection can no longer be read. Reconnect it to continue.`)
    this.name = 'CredentialUnreadableError'
  }
}

/** The `account` revocation columns of a chain known to be live. */
export const CLEARED_REFRESH_REVOCATION = {
  refreshRevokedAt: null,
  refreshRevokedCode: null,
  refreshRevokedTokenHash: null,
  refreshRevokedNotifiedHash: null,
} as const
