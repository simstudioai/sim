import { createLogger } from '@sim/logger'
import type { OAuthRefusalReason } from '@/lib/auth/oauth-token-family'

const logger = createLogger('OAuthTokenFamily')

/**
 * Why an OAuth login (one refresh-token family) was deleted. A client that
 * later presents one of its tokens is refused as `unknown`; this line is what
 * says why the login ended.
 */
export type OAuthLoginEndReason =
  | Extract<
      OAuthRefusalReason,
      | 'expired'
      | 'unknown'
      | 'token_reused'
      | 'token_mismatch'
      | 'scope_withdrawn'
      | 'rotation_limit'
      | 'consume_race'
    >
  | 'revoked_by_client'
  | 'revoked_by_user'
  | 'revoked_by_organization'
  | 'grants_revoked'
  | 'issuance_failed'

/**
 * Logs one line for logins that ended together. Call it only after the delete
 * has committed, with the count of family rows that delete returned, so a
 * rolled-back delete leaves no line. Carries no token, user or organization.
 */
export function logOAuthLoginsEnded(reason: OAuthLoginEndReason, families = 1): void {
  if (families === 0) return
  logger.info('OAuth token family ended', { reason, families })
}
