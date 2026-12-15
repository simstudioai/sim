/** What a session needs of one person's Glean sign-in. */
export interface GleanAccessToken {
  accessToken: string
  /** Null when Glean did not say which scopes it granted. */
  grantedScopes: string[] | null
  /** The only origin the token is ever sent to. */
  backendOrigin: string
  mcpServerUrl: string
}

/**
 * Where a session gets the person's token. What it throws reaches the session's caller unchanged,
 * so a lost sign-in, a broken registration and an outage stay apart.
 */
export interface GleanTokens {
  getToken(audience: 'mcp', signal?: AbortSignal): Promise<GleanAccessToken>
  /** Called once after Glean refused `rejectedAccessToken` with a 401. */
  refreshToken(
    audience: 'mcp',
    rejectedAccessToken: string,
    signal?: AbortSignal
  ): Promise<GleanAccessToken>
}
