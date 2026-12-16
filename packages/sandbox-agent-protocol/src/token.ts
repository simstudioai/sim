import { createHash } from 'node:crypto'

/**
 * The form of a bearer token the agent is given (as `SIM_SANDBOX_AGENT_TOKEN_SHA256`) and checks a
 * presented token against: the hex SHA-256 of its UTF-8 bytes.
 */
export function sandboxAgentTokenDigest(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}
