import {
  SANDBOX_AGENT_ENV_PREFIX,
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_HOST_ENV,
  SANDBOX_AGENT_PORT,
  SANDBOX_AGENT_PORT_ENV,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
  SANDBOX_AGENT_USER_DIRS_ENV,
  SANDBOX_NETWORK_GATE_PORT_ENV,
  sandboxAgentPathError,
} from '@sim/sandbox-agent-protocol'
import { stripTrailingSlashes } from '@sim/utils/string'

/** Everything the agent reads from its environment, captured once at startup. */
export interface AgentConfig {
  tokenSha256: Buffer
  expiresAtMs?: number
  /** Unset binds every address. */
  host?: string
  port: number
  /** Set when the agent starts latched; see {@link SANDBOX_NETWORK_GATE_PORT_ENV}. */
  networkGatePort?: number
  /** Environment every child starts from, before the request's own `envs`. */
  baseEnvironment: Record<string, string>
  /** Directories to create owned by the sandbox user at startup; see `prepareUserDirectories`. */
  userDirectories: string[]
}

/**
 * Parses {@link SANDBOX_AGENT_USER_DIRS_ENV}: unset or blank is no directories; otherwise every
 * comma-separated entry must be an absolute path with no NUL or `..` segment, or startup fails.
 * Trailing slashes are dropped and duplicates collapsed.
 */
function parseUserDirectories(raw: string | undefined): string[] {
  if (!raw?.trim()) return []
  const directories = new Set<string>()
  for (const entry of raw.split(',')) {
    const directory = entry.trim()
    const error = directory ? sandboxAgentPathError(directory) : 'Path cannot be empty'
    if (error) {
      throw new Error(`${SANDBOX_AGENT_USER_DIRS_ENV} entry ${JSON.stringify(entry)}: ${error}`)
    }
    directories.add(stripTrailingSlashes(directory) || '/')
  }
  return [...directories]
}

const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'

/**
 * Variables Kubernetes injects describing cluster services, in Docker link form:
 * `<NAME>_SERVICE_HOST`, `<NAME>_SERVICE_PORT[_<PORT>]` and
 * `<NAME>_PORT[_<N>_<PROTO>[_PROTO|_PORT|_ADDR]]`, for the `kubernetes` Service always and for
 * every other Service unless `enableServiceLinks` is off. They name orchestrator internals, not
 * anything the image defined, so children never see them; an image's own `KUBERNETES_VERSION`
 * matches none of these forms and survives.
 */
const ORCHESTRATOR_VARIABLE =
  /^([A-Z0-9_]+_SERVICE_(HOST|PORT(_\w+)?)|[A-Z0-9_]+_PORT(_\d+_(TCP|UDP|SCTP)(_(PROTO|PORT|ADDR))?)?)$/

/**
 * The environment a child starts from: the agent's own startup environment (so variables an
 * image declares with `ENV` reach commands, as on E2B) minus every agent-owned `SIM_SANDBOX_*`
 * variable and every orchestrator-injected one. A bare `<NAME>_PORT` is dropped only when it
 * holds a link URL (`tcp://…`), so an image's own `FOO_PORT=8080` survives.
 */
function childBaseEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const base: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || name.startsWith(SANDBOX_AGENT_ENV_PREFIX)) continue
    if (ORCHESTRATOR_VARIABLE.test(name)) {
      const isBarePort =
        /_PORT$/.test(name) &&
        !/_SERVICE_PORT$/.test(name) &&
        !/_PORT_\d+_(TCP|UDP|SCTP)_PORT$/.test(name)
      if (!isBarePort || /^(tcp|udp|sctp):\/\//.test(value)) continue
    }
    base[name] = value
  }
  base.PATH ||= DEFAULT_PATH
  return base
}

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

  const gateRaw = env[SANDBOX_NETWORK_GATE_PORT_ENV]
  const networkGatePort = gateRaw === undefined ? undefined : Number(gateRaw)
  if (
    networkGatePort !== undefined &&
    (!Number.isInteger(networkGatePort) || networkGatePort < 1 || networkGatePort > 65_535)
  ) {
    throw new Error(`${SANDBOX_NETWORK_GATE_PORT_ENV} must be a TCP port`)
  }

  const host = env[SANDBOX_AGENT_HOST_ENV]?.trim()
  const userDirectories = parseUserDirectories(env[SANDBOX_AGENT_USER_DIRS_ENV])
  const baseEnvironment = childBaseEnvironment(env)

  const config: AgentConfig = {
    tokenSha256: Buffer.from(tokenHex, 'hex'),
    ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
    ...(host ? { host } : {}),
    port,
    ...(networkGatePort !== undefined ? { networkGatePort } : {}),
    baseEnvironment,
    userDirectories,
  }

  for (const name of Object.keys(env)) {
    if (name.startsWith(SANDBOX_AGENT_ENV_PREFIX)) delete env[name]
  }
  return config
}
