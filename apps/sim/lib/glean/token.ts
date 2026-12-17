import { GleanTokenFailure } from '@/lib/glean/errors'

/**
 * A person's sign-in to Glean, as a request needs it. Glean documents one token for its MCP server
 * and its REST APIs.
 */
export interface GleanAccessToken {
  accessToken: string
  /** Scopes Glean reported at the last grant or refresh; null when it reported none. */
  grantedScopes: string[] | null
  /** The tenant's backend origin, which serves every API and is the only one the token is sent to. */
  backendOrigin: string
  mcpServerUrl: string
}

/**
 * Where a session gets the person's token. What it throws reaches the session's caller unchanged,
 * so a lost sign-in, a broken registration and an outage stay apart.
 */
export interface GleanTokens {
  getToken(signal?: AbortSignal): Promise<GleanAccessToken>
  /** After Glean refused `rejectedAccessToken` with a 401: refresh once and return the new token. */
  refreshToken(rejectedAccessToken: string, signal?: AbortSignal): Promise<GleanAccessToken>
}

/** Marks a failure to get a token as the token source's, so it is passed on as it is. */
export function gleanTokenFrom(token: Promise<GleanAccessToken>): Promise<GleanAccessToken> {
  return token.catch((error: unknown) => {
    throw new GleanTokenFailure(error)
  })
}
