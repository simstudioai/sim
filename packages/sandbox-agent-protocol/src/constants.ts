/** Port the agent listens on inside every sandbox (the same default as E2B's `envd`). */
export const SANDBOX_AGENT_PORT = 49983

/** Wire protocol version reported by `GET /healthz`; bumped on any incompatible change. */
export const SANDBOX_AGENT_PROTOCOL_VERSION = 1

/**
 * Hex SHA-256 of the bearer token. The agent never sees the plaintext token, so a process that
 * reads the agent's environment learns nothing it can authenticate with.
 */
export const SANDBOX_AGENT_TOKEN_SHA256_ENV = 'SIM_SANDBOX_AGENT_TOKEN_SHA256'

/** Epoch milliseconds at which the agent kills every process and exits. Optional. */
export const SANDBOX_AGENT_EXPIRES_AT_ENV = 'SIM_SANDBOX_EXPIRES_AT_MS'

/** Listen port override, for running more than one agent on a host (tests). */
export const SANDBOX_AGENT_PORT_ENV = 'SIM_SANDBOX_AGENT_PORT'

/**
 * Set on a sandbox that must not serve requests until its NetworkPolicy is seen to be enforced.
 * The agent then starts latched: it refuses every `/v1` route but the network gate's, and answers
 * gate probes on this port, until the gate is opened. Sim sets {@link SANDBOX_NETWORK_GATE_PORT}.
 */
export const SANDBOX_NETWORK_GATE_PORT_ENV = 'SIM_SANDBOX_NETWORK_GATE_PORT'

/**
 * Port both halves of the network gate probe: Sim dials it on the sandbox, and the sandbox dials
 * it on Sim. The sandbox NetworkPolicy refuses it both ways, so a probe that gets through shows
 * the policy is not enforced. Below Linux's ephemeral ports and Kubernetes NodePorts, so nothing
 * takes it by chance.
 */
export const SANDBOX_NETWORK_GATE_PORT = 19984

/** How long one gate probe may take; one that has not got through by then counts as blocked. */
export const SANDBOX_NETWORK_GATE_PROBE_TIMEOUT_MS = 500

/** Listen address override; the default binds every interface, as a pod IP requires. */
export const SANDBOX_AGENT_HOST_ENV = 'SIM_SANDBOX_AGENT_HOST'

/**
 * Comma-separated absolute directories the agent creates, owned by the sandbox user, before it
 * serves a request. Optional.
 *
 * E2B's `envd` runs as root and creates a missing parent directory owned by the user a file is
 * written for, so a root shell's `mkdir -p` and a later user-owned write into the same directory
 * both succeed there. The agent's user file writes run as uid 1000 and cannot create into a
 * directory a root command made first, so a provider names here the directories both kinds of
 * write share (mount inputs, harvested outputs) and the agent hands them to the user up front.
 */
export const SANDBOX_AGENT_USER_DIRS_ENV = 'SIM_SANDBOX_AGENT_USER_DIRS'

/** Every agent-owned variable starts with this, so the agent can delete them all at startup. */
export const SANDBOX_AGENT_ENV_PREFIX = 'SIM_SANDBOX_'

export const NDJSON_CONTENT_TYPE = 'application/x-ndjson'

/**
 * Response header on `GET /v1/files` carrying the exact number of bytes the body will hold: the
 * file's size when the agent opened it. A body that ends short of it was truncated in transit.
 */
export const SANDBOX_AGENT_FILE_SIZE_HEADER = 'X-Sim-File-Size'

/** Ceiling on a process timeout; E2B's continuous-runtime cap, which a sandbox never outlives. */
export const SANDBOX_AGENT_MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000

/** Ceiling on a process's retained stdout plus stderr. */
export const SANDBOX_AGENT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024

/**
 * Largest `data` payload in one output event. Bounds every NDJSON line, so a decoder can refuse
 * an oversized line as corruption instead of buffering it.
 */
export const SANDBOX_AGENT_MAX_EVENT_DATA_BYTES = 64 * 1024

/**
 * Bytes every output event costs against `maxOutputBytes` on top of its data, so a program
 * writing tiny chunks exhausts its budget in events rather than flooding the stream with them.
 */
export const SANDBOX_AGENT_OUTPUT_EVENT_OVERHEAD_BYTES = 64

/** Upper bound for one NDJSON line, including JSON escaping of a maximal output event. */
export const SANDBOX_AGENT_MAX_NDJSON_LINE_BYTES = 1024 * 1024

/**
 * How often an event stream carries a heartbeat while its process is silent. Keeps a quiet
 * process's stream inside HTTP client body timeouts (undici's default is 300 s).
 */
export const SANDBOX_AGENT_HEARTBEAT_MS = 15_000

/** Deepest listing `depth` accepted; symlinked directories make deeper walks unbounded. */
export const SANDBOX_AGENT_MAX_LIST_DEPTH = 32

/** Most entries one listing returns before it refuses with `too_large`. */
export const SANDBOX_AGENT_MAX_LIST_ENTRIES = 10_000

/** Identity untrusted code runs as, matching E2B's sandbox user. */
export const SANDBOX_AGENT_USER = {
  name: 'user',
  uid: 1000,
  gid: 1000,
  home: '/home/user',
} as const

/** Route paths, relative to the agent's base URL. */
export const SANDBOX_AGENT_ROUTES = {
  healthz: '/healthz',
  processes: '/v1/processes',
  files: '/v1/files',
  fileStat: '/v1/files/stat',
  fileList: '/v1/files/list',
  lifetime: '/v1/lifetime',
  networkGate: '/v1/network-gate',
} as const

/** `GET /v1/processes/{processKey}/events`. */
export function sandboxAgentProcessEventsPath(processKey: string): string {
  return `${SANDBOX_AGENT_ROUTES.processes}/${encodeURIComponent(processKey)}/events`
}

/** `POST /v1/processes/{processKey}/signal`. */
export function sandboxAgentProcessSignalPath(processKey: string): string {
  return `${SANDBOX_AGENT_ROUTES.processes}/${encodeURIComponent(processKey)}/signal`
}
