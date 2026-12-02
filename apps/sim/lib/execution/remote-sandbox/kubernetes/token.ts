import { createHash, hkdfSync } from 'node:crypto'

const TOKEN_INFO = 'sim/sandbox-agent/v1'
const TOKEN_BYTES = 32

/**
 * The bearer token for the agent in pod `podName`: HKDF-SHA256 over the app's internal secret,
 * salted with the pod name. Every app replica derives the same token for the same pod, so any of
 * them can reconnect without the token being stored anywhere; the pod only ever holds its digest.
 * The name is the salt (rather than the UID) because it is chosen before the pod exists.
 */
export function deriveSandboxAgentToken(secret: string, podName: string): string {
  return Buffer.from(hkdfSync('sha256', secret, podName, TOKEN_INFO, TOKEN_BYTES)).toString(
    'base64url'
  )
}

/** Hex SHA-256 of a token, the form the agent receives in its environment. */
export function sandboxAgentTokenDigest(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/**
 * The value of a pod's `sim.ai/session` label: a fixed-length digest of the session key, so the
 * key itself never appears in cluster metadata and always fits a label value.
 */
export function sessionLabelValue(sessionKey: string): string {
  return createHash('sha256').update(sessionKey, 'utf8').digest('hex').slice(0, 40)
}
