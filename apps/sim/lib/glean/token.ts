import { GleanTokenFailure } from '@/lib/glean/errors'

/** Which of Glean's APIs a token is for. */
export type GleanAudience = 'mcp' | 'rest'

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
  getToken(audience: GleanAudience, signal?: AbortSignal): Promise<GleanAccessToken>
  /** Called once after Glean refused `rejectedAccessToken` with a 401. */
  refreshToken(
    audience: GleanAudience,
    rejectedAccessToken: string,
    signal?: AbortSignal
  ): Promise<GleanAccessToken>
}

/** Marks a failure to get a token as the token source's, so it is passed on as it is. */
export function gleanTokenFrom(token: Promise<GleanAccessToken>): Promise<GleanAccessToken> {
  return token.catch((error: unknown) => {
    throw new GleanTokenFailure(error)
  })
}
