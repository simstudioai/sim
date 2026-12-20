import type { V1Container, V1Pod, V1SecurityContext } from '@kubernetes/client-node'
import {
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_MAX_TIMEOUT_MS,
  SANDBOX_AGENT_PORT,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
  SANDBOX_AGENT_USER_DIRS_ENV,
  SANDBOX_NETWORK_GATE_PORT,
  SANDBOX_NETWORK_GATE_PORT_ENV,
} from '@sim/sandbox-agent-protocol'
import {
  halfQuantity,
  type KubernetesSandboxSettings,
} from '@/lib/execution/remote-sandbox/kubernetes/settings'
import { SANDBOX_INPUT_DIR, SANDBOX_OUTPUT_DIR } from '@/lib/execution/remote-sandbox/paths'
import type { SandboxKind } from '@/lib/execution/remote-sandbox/types'

/** Marks every pod this provider creates; the reaper and session lookup select on it. */
const MANAGED_BY_LABEL = 'app.kubernetes.io/managed-by'
const MANAGED_BY_VALUE = 'sim'
const SANDBOX_KIND_LABEL = 'sim.ai/sandbox-kind'
/** Present only on session pods; its value is {@link sessionLabelValue} of the session key. */
export const SESSION_LABEL = 'sim.ai/session'
/** Epoch milliseconds after which the reaper may delete the pod. */
export const EXPIRES_AT_ANNOTATION = 'sim.ai/expires-at'
/**
 * Present (`true`) on a session pod too close to its 24-hour cap to serve the session's next
 * lease. Session lookups skip it; its deadline and the reaper treat it like any other pod.
 */
export const RETIRED_ANNOTATION = 'sim.ai/retired'

/** The network gate mode a pod was created under; absent on one whose agent started open. */
const NETWORK_GATE_ANNOTATION = 'sim.ai/network-gate'
/**
 * Keeps Karpenter (and EKS Auto Mode) from consolidating a node out from under a running sandbox,
 * which would end the user's code mid-run. The pod's own deadline still bounds how long it holds a node.
 */
const DO_NOT_DISRUPT_ANNOTATION = 'karpenter.sh/do-not-disrupt'

/** Pod label selector for every sandbox pod Sim manages. */
export const MANAGED_SELECTOR = `${MANAGED_BY_LABEL}=${MANAGED_BY_VALUE}`

/**
 * A pod never runs longer than this: the agent's own process ceiling (E2B's continuous-runtime
 * cap), applied as `activeDeadlineSeconds`.
 */
export const SANDBOX_POD_MAX_LIFETIME_MS = SANDBOX_AGENT_MAX_TIMEOUT_MS

export const SANDBOX_CONTAINER_NAME = 'sandbox'
const AGENT_INIT_CONTAINER_NAME = 'sim-agent'
const AGENT_VOLUME = 'sim-agent'
const AGENT_DIRECTORY = '/opt/sim-agent'
const AGENT_BINARY = `${AGENT_DIRECTORY}/sim-sandbox-agent`
const AGENT_PORT_NAME = 'agent'
/** The agent binary is ~155 MiB on x64 (arm64 is unmeasured); the volume holds only it. */
const AGENT_VOLUME_MIB = 256
/**
 * The installer's memory limit; the chart mirrors it in `sim.sandbox.agentInitLimit`. The kernel
 * charges the page cache of the binary it writes to the installer, so the limit holds a full
 * volume plus the Bun runtime (~8 MiB measured). Below the binary's size, reclaim stalls on dirty
 * pages and the copy is OOM-killed.
 */
const AGENT_INSTALLER_MEMORY = `${AGENT_VOLUME_MIB + 64}Mi`

/**
 * Writable scratch the sandbox user and dependency installs need. Each is an emptyDir capped at
 * the pod's ephemeral-storage limit, so a runaway write is evicted rather than filling the node.
 * That relies on the kubelet measuring the usage: EKS Nitro Sandboxes report emptyDir and
 * writable-layer usage as zero, so the kubelet cannot enforce the limit there.
 *
 * `/home/user` is deliberately not one: an emptyDir there is root-owned and hides the home the
 * image built for uid 1000 (its dotfiles and tool config), and the agent does not re-own an
 * existing home. Left on the container's own filesystem, the home keeps the image's ownership,
 * the agent creates it for an image without one, and its writes still count against the
 * container's ephemeral-storage limit.
 */
const SCRATCH_MOUNTS = [
  { name: 'tmp', mountPath: '/tmp' },
  { name: 'deps', mountPath: '/opt/sim-deps' },
] as const

/**
 * The agent runs as root inside the sandbox runtime so it can run `root` commands and drop to
 * uid 1000 for user code, but with only the capabilities that requires: changing file ownership
 * and identity, reading and writing across users' files, and signalling process groups.
 */
const SANDBOX_CAPABILITIES = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETUID', 'SETGID', 'KILL']

/**
 * Directories the agent creates owned by uid 1000 before serving. A one-shot run fetches URL
 * mounts with a root shell whose `mkdir -p` would otherwise leave the input directory root-owned,
 * so a later inline mount through the agent's uid-1000 file worker fails with EACCES. E2B never
 * hits this because `envd` (root) creates missing parents owned by the target user; handing these
 * directories to the user up front gives the same result without touching the shared mount code.
 */
const SANDBOX_USER_DIRECTORIES = [SANDBOX_INPUT_DIR, SANDBOX_OUTPUT_DIR].join(',')

/** Everything a sandbox pod is built from. */
interface SandboxPodInput {
  name: string
  kind: SandboxKind
  image: string
  settings: KubernetesSandboxSettings
  /** Hex SHA-256 of the agent's bearer token. */
  tokenDigest: string
  expiresAtMs: number
  /** {@link sessionLabelValue} of the session key, for a session pod. */
  sessionLabel?: string
}

function agentInstallerContainer(input: SandboxPodInput, security: V1SecurityContext): V1Container {
  return {
    name: AGENT_INIT_CONTAINER_NAME,
    image: input.settings.images.agent,
    command: ['/sim-sandbox-agent', 'install', AGENT_BINARY],
    volumeMounts: [{ name: AGENT_VOLUME, mountPath: AGENT_DIRECTORY }],
    // Explicit, because the namespace's ResourceQuota counts limits and a LimitRange default
    // would otherwise size it. Copying one binary needs little CPU. An init container's limit
    // counts toward the pod's only where it exceeds the sandbox container's, so the quota is
    // unchanged for any sandbox given at least AGENT_INSTALLER_MEMORY.
    resources: {
      requests: { cpu: '10m', memory: '32Mi', 'ephemeral-storage': '32Mi' },
      limits: { cpu: '100m', memory: AGENT_INSTALLER_MEMORY, 'ephemeral-storage': '32Mi' },
    },
    securityContext: { ...security, capabilities: { drop: ['ALL'] }, readOnlyRootFilesystem: true },
  }
}

/**
 * The pod for one sandbox. Pure, so its security properties are asserted directly:
 *
 * - It runs under the configured RuntimeClass (the isolation boundary) and never receives a
 *   service-account token, Service environment, host namespace, or privilege escalation.
 * - The agent binary comes from an init container into a volume the sandbox mounts read-only, so
 *   any image can host the agent and user code cannot replace the binary the agent re-executes.
 * - `shareProcessNamespace` puts the pause container at PID 1 to reap zombies the agent (a Bun
 *   process, which cannot reap) would otherwise leave behind.
 * - `activeDeadlineSeconds` is the hard lifetime cap, set once and never raised; the agent's own
 *   deadline (`expiresAtMs`) ends the pod earlier, and `restartPolicy: Never` keeps it ended.
 */
export function buildSandboxPod(input: SandboxPodInput): V1Pod {
  const { settings } = input
  const { cpu, memory, ephemeralStorage } = settings.resources
  const security: V1SecurityContext = {
    allowPrivilegeEscalation: false,
    privileged: false,
    runAsUser: 0,
    runAsGroup: 0,
    // Required by the sandbox admission policy under every runtime; GKE Sandbox does not apply it.
    seccompProfile: { type: 'RuntimeDefault' },
  }
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: input.name,
      namespace: settings.namespace,
      labels: {
        [MANAGED_BY_LABEL]: MANAGED_BY_VALUE,
        [SANDBOX_KIND_LABEL]: input.kind,
        ...(input.sessionLabel ? { [SESSION_LABEL]: input.sessionLabel } : {}),
      },
      annotations: {
        [EXPIRES_AT_ANNOTATION]: String(input.expiresAtMs),
        ...(settings.networkGate === 'off'
          ? {}
          : { [NETWORK_GATE_ANNOTATION]: settings.networkGate }),
        [DO_NOT_DISRUPT_ANNOTATION]: 'true',
      },
    },
    spec: {
      ...(settings.runtimeClassName ? { runtimeClassName: settings.runtimeClassName } : {}),
      restartPolicy: 'Never',
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      shareProcessNamespace: true,
      hostNetwork: false,
      hostPID: false,
      hostIPC: false,
      activeDeadlineSeconds: SANDBOX_POD_MAX_LIFETIME_MS / 1000,
      terminationGracePeriodSeconds: 5,
      ...(settings.nodeSelector ? { nodeSelector: settings.nodeSelector } : {}),
      ...(settings.tolerations ? { tolerations: settings.tolerations } : {}),
      ...(settings.imagePullSecret
        ? { imagePullSecrets: [{ name: settings.imagePullSecret }] }
        : {}),
      initContainers: [agentInstallerContainer(input, security)],
      containers: [
        {
          name: SANDBOX_CONTAINER_NAME,
          image: input.image,
          command: [AGENT_BINARY],
          env: [
            { name: SANDBOX_AGENT_TOKEN_SHA256_ENV, value: input.tokenDigest },
            { name: SANDBOX_AGENT_EXPIRES_AT_ENV, value: String(input.expiresAtMs) },
            { name: SANDBOX_AGENT_USER_DIRS_ENV, value: SANDBOX_USER_DIRECTORIES },
            ...(settings.networkGate === 'off'
              ? []
              : [
                  { name: SANDBOX_NETWORK_GATE_PORT_ENV, value: String(SANDBOX_NETWORK_GATE_PORT) },
                ]),
          ],
          ports: [{ name: AGENT_PORT_NAME, containerPort: SANDBOX_AGENT_PORT, protocol: 'TCP' }],
          resources: {
            limits: { cpu, memory, 'ephemeral-storage': ephemeralStorage },
            requests: {
              cpu: halfQuantity(cpu, 'cpu'),
              memory: halfQuantity(memory, 'bytes'),
              'ephemeral-storage': halfQuantity(ephemeralStorage, 'bytes'),
            },
          },
          securityContext: {
            ...security,
            capabilities: { drop: ['ALL'], add: SANDBOX_CAPABILITIES },
          },
          volumeMounts: [
            { name: AGENT_VOLUME, mountPath: AGENT_DIRECTORY, readOnly: true },
            ...SCRATCH_MOUNTS.map(({ name, mountPath }) => ({ name, mountPath })),
          ],
        },
      ],
      volumes: [
        { name: AGENT_VOLUME, emptyDir: { sizeLimit: `${AGENT_VOLUME_MIB}Mi` } },
        ...SCRATCH_MOUNTS.map(({ name }) => ({
          name,
          emptyDir: { sizeLimit: ephemeralStorage },
        })),
      ],
    },
  }
}

/** True for a pod this provider created, by its managed-by label. */
export function isSimManagedPod(pod: V1Pod): boolean {
  return pod.metadata?.labels?.[MANAGED_BY_LABEL] === MANAGED_BY_VALUE
}

/**
 * The agent's base URL: the pod's IP and the protocol's fixed agent port. Null until the pod has
 * an IP.
 *
 * The transport is plain HTTP on the pod network: the agent's bearer token and every command and
 * file cross it unencrypted. That is why the sandbox namespace must admit only Sim's pods on the
 * agent port (a NetworkPolicy), and why each token is derived per pod, so one pod's token cannot
 * open another's agent.
 */
export function agentBaseUrl(pod: V1Pod): string | null {
  const ip = pod.status?.podIP
  if (!ip) return null
  return `http://${ip.includes(':') ? `[${ip}]` : ip}:${SANDBOX_AGENT_PORT}`
}

/** One address of a pod, with the ports its agent serves there. */
export interface AgentEndpoint {
  host: string
  agentPort: number
  gatePort: number
}

/** Every address of the pod, its primary one first; two on a dual-stack cluster. */
export function agentEndpoints(pod: V1Pod): AgentEndpoint[] {
  const { podIP, podIPs } = pod.status ?? {}
  const hosts = new Set([podIP, ...(podIPs ?? []).map(({ ip }) => ip)])
  return [...hosts].flatMap((host) =>
    host ? [{ host, agentPort: SANDBOX_AGENT_PORT, gatePort: SANDBOX_NETWORK_GATE_PORT }] : []
  )
}

/** The network gate mode the pod was created under: `off` when its agent started open. */
export function podNetworkGate(pod: V1Pod): string {
  return pod.metadata?.annotations?.[NETWORK_GATE_ANNOTATION] ?? 'off'
}

/** The pod's `sim.ai/expires-at`, or null when it is missing or malformed. */
export function podExpiresAtMs(pod: V1Pod): number | null {
  const raw = pod.metadata?.annotations?.[EXPIRES_AT_ANNOTATION]
  const value = raw === undefined ? Number.NaN : Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

/** True for a session pod a lookup retired; see {@link RETIRED_ANNOTATION}. */
export function isRetiredPod(pod: V1Pod): boolean {
  return pod.metadata?.annotations?.[RETIRED_ANNOTATION] === 'true'
}

/** The token digest the pod's agent was started with. */
export function podTokenDigest(pod: V1Pod): string | undefined {
  return pod.spec?.containers
    .find(({ name }) => name === SANDBOX_CONTAINER_NAME)
    ?.env?.find(({ name }) => name === SANDBOX_AGENT_TOKEN_SHA256_ENV)?.value
}

/**
 * When `activeDeadlineSeconds` ends the pod: counted from its start, or from its creation while
 * it has not started (a later start only moves it later).
 */
export function podHardDeadlineMs(pod: V1Pod): number | null {
  const started = pod.status?.startTime ?? pod.metadata?.creationTimestamp
  return started ? new Date(started).getTime() + SANDBOX_POD_MAX_LIFETIME_MS : null
}
