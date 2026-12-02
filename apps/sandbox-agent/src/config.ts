import {
  SANDBOX_AGENT_ENV_PREFIX,
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_HOST_ENV,
  SANDBOX_AGENT_PORT,
  SANDBOX_AGENT_PORT_ENV,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
} from '@sim/sandbox-agent-protocol'

/** Everything the agent reads from its environment, captured once at startup. */
export interface AgentConfig {
  tokenSha256: Buffer
  expiresAtMs?: number
  host: string
  port: number
  /** Environment every child starts from, before the request's own `envs`. */
  baseEnvironment: Record<string, string>
}

const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'

/** Variables a child inherits from the agent; everything else in the agent's env stays behind. */
const INHERITED_VARIABLES = ['PATH', 'LANG', 'TZ'] as const

/**
 * Reads the agent's configuration and then deletes every `SIM_SANDBOX_*` variable from its own
 * environment, so nothing later in the process (a child spawned without an explicit env, a
 * diagnostic dump) can pass them on. Throws on a missing or malformed token hash: an agent that
 * cannot authenticate must not start.
 */
export function readAgentConfig(env: NodeJS.ProcessEnv): AgentConfig {
  const tokenHex = env[SANDBOX_AGENT_TOKEN_SHA256_ENV]?.trim().toLowerCase() ?? ''
  if (!/^[0-9a-f]{64}$/.test(tokenHex)) {
    throw new Error(`${SANDBOX_AGENT_TOKEN_SHA256_ENV} must be a hex SHA-256 digest`)
  }

  const expiresRaw = env[SANDBOX_AGENT_EXPIRES_AT_ENV]?.trim()
  const expiresAtMs = expiresRaw ? Number(expiresRaw) : undefined
  if (expiresAtMs !== undefined && (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0)) {
    throw new Error(`${SANDBOX_AGENT_EXPIRES_AT_ENV} must be epoch milliseconds`)
  }

  const portRaw = env[SANDBOX_AGENT_PORT_ENV]?.trim()
  const port = portRaw ? Number(portRaw) : SANDBOX_AGENT_PORT
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`${SANDBOX_AGENT_PORT_ENV} must be a TCP port`)
  }

  const baseEnvironment: Record<string, string> = { PATH: DEFAULT_PATH }
  for (const name of INHERITED_VARIABLES) {
    const value = env[name]
    if (value) baseEnvironment[name] = value
  }

  const config: AgentConfig = {
    tokenSha256: Buffer.from(tokenHex, 'hex'),
    ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
    host: env[SANDBOX_AGENT_HOST_ENV]?.trim() || '0.0.0.0',
    port,
    baseEnvironment,
  }

  for (const name of Object.keys(env)) {
    if (name.startsWith(SANDBOX_AGENT_ENV_PREFIX)) delete env[name]
  }
  return config
}
