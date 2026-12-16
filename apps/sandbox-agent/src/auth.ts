import { timingSafeEqual } from 'node:crypto'
import { sandboxAgentTokenDigest } from '@sim/sandbox-agent-protocol'

/**
 * Checks an RFC 6750 `Authorization: Bearer <token>` header against the configured digest.
 * Hashing first makes both operands 32 bytes, so `timingSafeEqual` never sees a length mismatch
 * and the comparison time says nothing about the token.
 */
export function isAuthorized(header: string | null, expectedSha256: Buffer): boolean {
  if (!header) return false
  // RFC 6750: a case-insensitive scheme, then one or more spaces before the token.
  const match = /^Bearer +([\x21-\x7e]+)$/i.exec(header)
  if (!match) return false
  return timingSafeEqual(Buffer.from(sandboxAgentTokenDigest(match[1]), 'hex'), expectedSha256)
}
