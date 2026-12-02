import { hkdfSync } from 'node:crypto'
import { sandboxAgentTokenDigest } from '@sim/sandbox-agent-protocol'
import { sha256Hex } from '@sim/security/hash'

const TOKEN_INFO = 'sim/sandbox-agent/v1'
const TOKEN_BYTES = 32

/** The bearer token for one pod's agent, and the hex SHA-256 digest the pod is started with. */
interface PodAgentCredentials {
  token: string
  digest: string
}

/**
 * The credentials for the agent in pod `podName`: an HKDF-SHA256 token over the app's internal
 * secret, salted with the pod name, and its digest. Every app replica derives the same token for
 * the same pod, so any of them can reconnect without the token being stored anywhere; the pod
 * only ever holds the digest. The name is the salt (rather than the UID) because it is chosen
 * before the pod exists.
 */
export function podAgentCredentials(secret: string, podName: string): PodAgentCredentials {
  const token = Buffer.from(hkdfSync('sha256', secret, podName, TOKEN_INFO, TOKEN_BYTES)).toString(
    'base64url'
  )
  return { token, digest: sandboxAgentTokenDigest(token) }
}

/**
 * The value of a pod's `sim.ai/session` label: a fixed-length digest of the session key, so the
 * key itself never appears in cluster metadata and always fits a label value.
 */
export function sessionLabelValue(sessionKey: string): string {
  return sha256Hex(sessionKey).slice(0, 40)
}
