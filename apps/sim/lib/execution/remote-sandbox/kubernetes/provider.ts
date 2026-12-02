import type { KubeConfig, V1Pod } from '@kubernetes/client-node'
import { createLogger } from '@sim/logger'
import {
  healthzResponseSchema,
  SANDBOX_AGENT_ROUTES,
  sandboxAgentProcessSignalPath,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateShortId } from '@sim/utils/id'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { compareStrings } from '@sim/utils/string'
import { env } from '@/lib/core/config/env'
import type { CodeLanguage } from '@/lib/execution/languages'
import {
  SandboxAgentClient,
  SandboxAgentRequestError,
} from '@/lib/execution/remote-sandbox/agent/client'
import { createAgentSandboxHandle } from '@/lib/execution/remote-sandbox/agent/handle'
import {
  KubernetesApiError,
  loadDefaultKubeConfig,
  openSandboxCluster,
  type SandboxCluster,
} from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import {
  isRetryableKubernetesFailure,
  KubernetesSandboxCapacityError,
  KubernetesSandboxConfigError,
  toPodCreateError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { bindSandboxPod } from '@/lib/execution/remote-sandbox/kubernetes/handle'
import { IsolationGuard } from '@/lib/execution/remote-sandbox/kubernetes/isolation'
import {
  agentBaseUrl,
  buildSandboxPod,
  MANAGED_SELECTOR,
  podExpiresAtMs,
  podHardDeadlineMs,
  podTokenDigest,
  SANDBOX_CONTAINER_NAME,
  SANDBOX_POD_MAX_LIFETIME_MS,
  SESSION_LABEL,
} from '@/lib/execution/remote-sandbox/kubernetes/pod'
import { reapSandboxPods } from '@/lib/execution/remote-sandbox/kubernetes/reaper'
import {
  imageFor,
  imageVariableFor,
  type KubernetesSandboxSettings,
  readKubernetesSandboxSettings,
} from '@/lib/execution/remote-sandbox/kubernetes/settings'
import {
  deriveSandboxAgentToken,
  sandboxAgentTokenDigest,
  sessionLabelValue,
} from '@/lib/execution/remote-sandbox/kubernetes/token'
import type { SessionProcessIdentity } from '@/lib/execution/remote-sandbox/session-process'
import type {
  CreateSandboxOptions,
  SandboxHandle,
  SandboxKind,
  SandboxProvider,
} from '@/lib/execution/remote-sandbox/types'

const logger = createLogger('KubernetesSandboxProvider')

/** Lifetime of a sandbox whose caller asked for none, matching E2B's default. */
const DEFAULT_SANDBOX_LIFETIME_MS = 5 * 60_000

/**
 * Longest a create waits for its pod to run and its agent to answer. Covers a cold image pull of
 * the Function image on a fresh node; a pod that cannot start by then is deleted.
 */
const CREATE_TIMEOUT_MS = 3 * 60_000

const MAX_CREATE_ATTEMPTS = 3
const CREATE_BACKOFF = { baseMs: 500, maxMs: 5_000 }
const HEALTH_BACKOFF = { baseMs: 100, maxMs: 1_000 }
const HEALTH_REQUEST_TIMEOUT_MS = 2_000

/** Pod names: a fixed prefix plus 20 random lowercase alphanumerics (~103 bits). */
const POD_NAME_PREFIX = 'sim-sbx-'
const POD_NAME_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Container waiting reasons that will not clear without an operator: fail the create now. */
const FATAL_WAITING_REASONS = new Set([
  'ErrImagePull',
  'ImagePullBackOff',
  'InvalidImageName',
  'ErrImageNeverPull',
  'CreateContainerConfigError',
])

/** Rounds to whole seconds (the pod deadline's unit) and caps at the pod's hard lifetime. */
function resolveKubernetesSandboxLifetimeMs(lifetimeMs: number): number {
  return Math.min(Math.ceil(lifetimeMs / 1000) * 1000, SANDBOX_POD_MAX_LIFETIME_MS)
}

function newPodName(): string {
  return `${POD_NAME_PREFIX}${generateShortId(20, POD_NAME_ALPHABET)}`
}

type PodProgress =
  | { state: 'ready'; baseUrl: string }
  | { state: 'pending'; detail?: string }
  | { state: 'failed'; error: Error }

/**
 * Where a starting pod stands. `failed` when it can no longer become ready: it finished, is being
 * deleted, or one of its containers is stuck on an image or configuration problem. Returned rather
 * than thrown, because it is also evaluated inside the watch callback, whose errors the client
 * discards.
 */
function podProgress(pod: V1Pod, kind: SandboxKind): PodProgress {
  const name = pod.metadata?.name ?? 'sandbox pod'
  if (pod.metadata?.deletionTimestamp) {
    return { state: 'failed', error: new Error(`Sandbox pod ${name} was deleted while starting`) }
  }
  const phase = pod.status?.phase
  if (phase === 'Succeeded' || phase === 'Failed') {
    return {
      state: 'failed',
      error: new Error(
        `Sandbox pod ${name} stopped before its agent started (${pod.status?.reason ?? phase}${pod.status?.message ? `: ${pod.status.message}` : ''})`
      ),
    }
  }
  const statuses = [
    ...(pod.status?.initContainerStatuses ?? []).map((status) => ({ status, init: true })),
    ...(pod.status?.containerStatuses ?? []).map((status) => ({ status, init: false })),
  ]
  for (const { status, init } of statuses) {
    const waiting = status.state?.waiting
    if (!waiting?.reason || !FATAL_WAITING_REASONS.has(waiting.reason)) continue
    const variable = init ? 'SANDBOX_K8S_AGENT_IMAGE' : imageVariableFor(kind)
    return {
      state: 'failed',
      error: new KubernetesSandboxConfigError(
        `Sandbox pod ${name} cannot start its ${init ? 'agent installer' : 'sandbox'} container (${waiting.reason}): ${waiting.message ?? status.image}. Check that ${variable} names an image the cluster can pull, and set SANDBOX_K8S_IMAGE_PULL_SECRET for a private registry.`
      ),
    }
  }
  const sandboxRunning = pod.status?.containerStatuses?.some(
    (status) => status.name === SANDBOX_CONTAINER_NAME && status.state?.running
  )
  const baseUrl = agentBaseUrl(pod)
  if (phase === 'Running' && sandboxRunning && baseUrl) return { state: 'ready', baseUrl }
  const unscheduled = pod.status?.conditions?.find(
    (condition) => condition.type === 'PodScheduled' && condition.status === 'False'
  )
  const detail = unscheduled?.message ?? pod.status?.message ?? phase
  return { state: 'pending', ...(detail ? { detail } : {}) }
}

/** Polls the agent's `/healthz` until it answers as a compatible agent or `signal` aborts. */
async function waitForAgent(baseUrl: string, signal: AbortSignal): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    let response: Response | undefined
    try {
      // egress-direct: the sandbox agent is an operator-local pod endpoint, never a workspace egress target
      response = await fetch(`${baseUrl}${SANDBOX_AGENT_ROUTES.healthz}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS)]),
      })
    } catch {
      signal.throwIfAborted()
    }
    if (response?.ok) {
      const health = healthzResponseSchema.safeParse(await response.json().catch(() => null))
      if (health.success) return
      throw new KubernetesSandboxConfigError(
        "The sandbox agent does not speak this Sim release's protocol. Set SANDBOX_K8S_AGENT_IMAGE to the agent image of this release (or unset it to use the default)."
      )
    }
    await sleep(backoffWithJitter(attempt, null, HEALTH_BACKOFF))
  }
}

function readSettings(): KubernetesSandboxSettings {
  return readKubernetesSandboxSettings(env)
}

/**
 * The Kubernetes sandbox provider: one pod per sandbox, reached over its agent's HTTP API. It
 * keeps no per-sandbox state in memory. A pod's labels, its `sim.ai/expires-at` annotation, and a
 * token derived from its name are everything a replica needs, so any app replica can reconnect to
 * a session, stop its commands, or reap it.
 */
function createKubernetesSandboxProvider(): SandboxProvider {
  let opened: {
    namespace: string
    access: Promise<{ cluster: SandboxCluster; guard: IsolationGuard }>
  } | null = null

  function open(settings: KubernetesSandboxSettings) {
    if (opened?.namespace === settings.namespace) return opened.access
    const access = (async () => {
      let config: KubeConfig
      try {
        config = await loadDefaultKubeConfig()
      } catch (error) {
        throw new KubernetesSandboxConfigError(
          `Could not load Kubernetes API credentials (${getErrorMessage(error)}). Run Sim in the cluster with a service account, or set KUBECONFIG.`,
          { cause: error }
        )
      }
      const cluster = await openSandboxCluster(config, settings.namespace)
      return { cluster, guard: new IsolationGuard(cluster) }
    })()
    const entry = { namespace: settings.namespace, access }
    opened = entry
    access.catch(() => {
      if (opened === entry) opened = null
    })
    return access
  }

  /**
   * Creates the pod, retrying throttling and unanswered requests. A retry after a request that may
   * have reached the API server reuses the pod name, so a 409 then is our own pod, recognised by
   * its token digest; a 409 on a fresh name is a collision and takes a new one.
   */
  async function createPod(
    cluster: SandboxCluster,
    settings: KubernetesSandboxSettings,
    build: (name: string, tokenDigest: string) => V1Pod
  ): Promise<{ pod: V1Pod; token: string }> {
    let name = newPodName()
    let maybeCreated = false
    for (let attempt = 1; ; attempt++) {
      const token = deriveSandboxAgentToken(settings.tokenSecret, name)
      const digest = sandboxAgentTokenDigest(token)
      try {
        return { pod: await cluster.createPod(build(name, digest)), token }
      } catch (error) {
        if (!(error instanceof KubernetesApiError)) throw error
        const { failure } = error
        if (failure.status === 409) {
          if (maybeCreated) {
            const existing = await cluster.readPod(name)
            if (existing && podTokenDigest(existing) === digest) return { pod: existing, token }
          }
          if (attempt >= MAX_CREATE_ATTEMPTS) throw toPodCreateError(failure, settings.namespace)
          name = newPodName()
          maybeCreated = false
          continue
        }
        if (attempt >= MAX_CREATE_ATTEMPTS || !isRetryableKubernetesFailure(failure)) {
          throw toPodCreateError(failure, settings.namespace)
        }
        maybeCreated = maybeCreated || failure.status !== 429
        logger.warn('Sandbox pod create failed; retrying', { attempt, status: failure.status })
        await sleep(
          backoffWithJitter(attempt, parseRetryAfter(failure.retryAfter ?? null), CREATE_BACKOFF)
        )
      }
    }
  }

  /** Follows the pod with a watch until it runs, then waits for its agent; bounded by `signal`. */
  async function waitUntilReady(
    cluster: SandboxCluster,
    created: V1Pod,
    kind: SandboxKind,
    signal: AbortSignal
  ): Promise<{ pod: V1Pod; baseUrl: string }> {
    const name = created.metadata?.name ?? ''
    let pod = created
    let detail: string | undefined
    try {
      for (;;) {
        const progress = podProgress(pod, kind)
        if (progress.state === 'failed') throw progress.error
        if (progress.state === 'ready') {
          await waitForAgent(progress.baseUrl, signal)
          return { pod, baseUrl: progress.baseUrl }
        }
        detail = progress.detail
        const changed = await cluster.watchPod(
          name,
          pod.metadata?.resourceVersion,
          (update) => {
            pod = update
            return podProgress(update, kind).state !== 'pending'
          },
          signal
        )
        if (!changed) {
          const latest = await cluster.readPod(name)
          if (!latest) throw new Error(`Sandbox pod ${name} was deleted while starting`)
          pod = latest
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error
      const reached = agentBaseUrl(pod)
      throw new KubernetesSandboxCapacityError(
        reached
          ? `Sandbox pod ${name} is running but Sim could not reach its agent at ${reached}. Check that a NetworkPolicy lets Sim's pods reach the sandbox namespace on the agent port.`
          : `Sandbox pod ${name} did not start before its create deadline${detail ? ` (${detail})` : ''}. The cluster may be out of capacity for sandboxes.`,
        { cause: error }
      )
    }
  }

  function connect(
    cluster: SandboxCluster,
    pod: V1Pod,
    baseUrl: string,
    token: string,
    options: { language?: CodeLanguage; session: boolean; fallbackExpiresAtMs: number }
  ): SandboxHandle {
    const name = pod.metadata?.name ?? ''
    const expiresAtMs = podExpiresAtMs(pod) ?? options.fallbackExpiresAtMs
    const agent = createAgentSandboxHandle({
      sandboxId: name,
      baseUrl,
      token,
      expiresAtMs,
      session: options.session,
      ...(options.language ? { language: options.language } : {}),
      kill: () => cluster.deletePod(name),
    })
    return bindSandboxPod(
      agent,
      {
        name,
        expiresAtMs,
        hardDeadlineMs: podHardDeadlineMs(pod) ?? Date.now() + SANDBOX_POD_MAX_LIFETIME_MS,
      },
      cluster
    )
  }

  return {
    id: 'kubernetes',
    dependencyStrategy: 'runtime',
    resolveLifetimeMs: resolveKubernetesSandboxLifetimeMs,

    async create(kind: SandboxKind, options?: CreateSandboxOptions): Promise<SandboxHandle> {
      const settings = readSettings()
      const image = imageFor(kind, settings, options?.imageRef)
      const { cluster, guard } = await open(settings)
      await guard.assertIsolated(settings)

      const lifetimeMs = resolveKubernetesSandboxLifetimeMs(
        options?.lifetimeMs ?? DEFAULT_SANDBOX_LIFETIME_MS
      )
      const requestedAtMs = Date.now()
      const expiresAtMs = requestedAtMs + lifetimeMs
      const sessionLabel = options?.sessionKey ? sessionLabelValue(options.sessionKey) : undefined
      logger.info('Creating Kubernetes sandbox pod', { kind, image, namespace: settings.namespace })
      options?.onProviderRequestStarted?.(requestedAtMs)
      const { pod, token } = await createPod(cluster, settings, (name, tokenDigest) =>
        buildSandboxPod({
          name,
          kind,
          image,
          settings,
          tokenDigest,
          expiresAtMs,
          ...(sessionLabel ? { sessionLabel } : {}),
        })
      )
      const name = pod.metadata?.name ?? ''
      try {
        const ready = await waitUntilReady(
          cluster,
          pod,
          kind,
          AbortSignal.timeout(Math.max(1, Math.min(CREATE_TIMEOUT_MS, expiresAtMs - Date.now())))
        )
        return connect(cluster, ready.pod, ready.baseUrl, token, {
          ...(options?.language ? { language: options.language } : {}),
          session: sessionLabel !== undefined,
          fallbackExpiresAtMs: expiresAtMs,
        })
      } catch (error) {
        await cluster.deletePod(name).catch((deleteError: unknown) => {
          logger.warn('Failed to delete a sandbox pod that did not start; the reaper retries', {
            name,
            error: getErrorMessage(deleteError),
          })
        })
        throw error
      }
    },

    async findSessionSandbox(
      key: string,
      options: { language?: CodeLanguage; lifetimeMs?: number }
    ): Promise<SandboxHandle | null> {
      const settings = readSettings()
      const { cluster } = await open(settings)
      const pods = await cluster.listPods(
        `${MANAGED_SELECTOR},${SESSION_LABEL}=${sessionLabelValue(key)}`
      )
      const pod = selectSessionPod(pods, {
        nowMs: Date.now(),
        leaseMs: options.lifetimeMs ?? 0,
        tokenDigest: (name) =>
          sandboxAgentTokenDigest(deriveSandboxAgentToken(settings.tokenSecret, name)),
      })
      const baseUrl = pod ? agentBaseUrl(pod) : null
      if (!pod?.metadata?.name || !baseUrl) return null
      return connect(
        cluster,
        pod,
        baseUrl,
        deriveSandboxAgentToken(settings.tokenSecret, pod.metadata.name),
        {
          ...(options.language ? { language: options.language } : {}),
          session: true,
          fallbackExpiresAtMs: Date.now(),
        }
      )
    },

    async stopSessionProcess(process: SessionProcessIdentity, signal: AbortSignal): Promise<void> {
      const settings = readSettings()
      const { cluster } = await open(settings)
      const pod = await cluster.readPod(process.sandboxId)
      const baseUrl = pod ? agentBaseUrl(pod) : null
      // Only the session's own running pod can still hold the process; anything else is gone.
      if (
        !pod ||
        !baseUrl ||
        pod.status?.phase !== 'Running' ||
        pod.metadata?.labels?.[SESSION_LABEL] !== sessionLabelValue(process.sessionKey)
      ) {
        return
      }
      const client = new SandboxAgentClient(
        baseUrl,
        deriveSandboxAgentToken(settings.tokenSecret, process.sandboxId)
      )
      try {
        await client.request(sandboxAgentProcessSignalPath(process.id), {
          method: 'POST',
          json: { signal: 'SIGKILL' },
          signal,
          retry: true,
        })
      } catch (error) {
        if (error instanceof SandboxAgentRequestError && error.code === 'not_found') return
        throw error
      }
    },

    async reapExpiredSandboxes(deadline: AbortSignal) {
      const { cluster } = await open(readSettings())
      return reapSandboxPods(cluster, deadline)
    },
  }
}

/**
 * The session pod to reconnect to: running, reachable, not past its `sim.ai/expires-at`, able to
 * stay up for the requested lease before its hard deadline, and started with the token this
 * deployment derives for it (a pod from before a secret rotation can never authenticate). The
 * oldest wins, so concurrent creates that raced converge on one pod.
 */
function selectSessionPod(
  pods: readonly V1Pod[],
  options: { nowMs: number; leaseMs: number; tokenDigest: (podName: string) => string }
): V1Pod | null {
  const usable = pods.filter((pod) => {
    const name = pod.metadata?.name
    if (!name || pod.metadata?.deletionTimestamp || pod.status?.phase !== 'Running') return false
    if (!agentBaseUrl(pod)) return false
    const expiresAtMs = podExpiresAtMs(pod)
    const hardDeadlineMs = podHardDeadlineMs(pod)
    if (expiresAtMs === null || expiresAtMs <= options.nowMs) return false
    if (hardDeadlineMs === null || hardDeadlineMs < options.nowMs + options.leaseMs) return false
    return podTokenDigest(pod) === options.tokenDigest(name)
  })
  usable.sort(
    (a, b) =>
      new Date(a.metadata?.creationTimestamp ?? 0).getTime() -
        new Date(b.metadata?.creationTimestamp ?? 0).getTime() ||
      compareStrings(a.metadata?.name ?? '', b.metadata?.name ?? '')
  )
  return usable[0] ?? null
}

/** The provider selected by `SANDBOX_PROVIDER=kubernetes`. Inert until a sandbox is requested. */
export const kubernetesProvider = createKubernetesSandboxProvider()
