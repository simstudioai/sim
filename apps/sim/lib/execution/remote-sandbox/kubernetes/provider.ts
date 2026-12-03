import type { CoreV1Event, V1Pod } from '@kubernetes/client-node'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { generateShortId } from '@sim/utils/id'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { compareStrings } from '@sim/utils/string'
import { env } from '@/lib/core/config/env'
import { isInsideTriggerRun } from '@/lib/core/config/trigger-runtime'
import type { CodeLanguage } from '@/lib/execution/languages'
import { SandboxAgentClient } from '@/lib/execution/remote-sandbox/agent/client'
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
import { IsolationGuard } from '@/lib/execution/remote-sandbox/kubernetes/isolation'
import {
  agentBaseUrl,
  buildSandboxPod,
  isRetiredPod,
  isSimManagedPod,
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
  podAgentCredentials,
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
/** Pause before re-watching a pod whose watch ended without news; an API outage must not spin. */
const WATCH_BACKOFF = { baseMs: 250, maxMs: 5_000 }
const HEALTH_BACKOFF = { baseMs: 100, maxMs: 1_000 }
const HEALTH_REQUEST_TIMEOUT_MS = 2_000
/**
 * Longest a session lookup waits for a running pod's agent to answer: another replica's create
 * can still be bringing it up. A pod whose agent stays silent fails the lookup.
 */
const SESSION_AGENT_TIMEOUT_MS = 15_000

/**
 * Least time a session pod must have left before its 24-hour cap to be reused: the session's idle
 * lease (`SESSION_SANDBOX_IDLE_MS`). A longer lease is served by the same pod until the cap ends
 * the run, as on E2B, rather than by a new pod that would lose the workbench's files.
 */
const SESSION_REUSE_FLOOR_MS = 5 * 60_000

/** Names what could stand between Sim and a pod's agent, for errors about an unreachable one. */
const AGENT_PATH_HINT =
  "Check that a NetworkPolicy lets Sim's pods reach the sandbox namespace on the agent port, and that no proxy or service mesh intercepts Sim's traffic to pod IPs."

/** Pod names: a fixed prefix plus 20 random lowercase alphanumerics (~103 bits). */
const POD_NAME_PREFIX = 'sim-sbx-'
const POD_NAME_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Container waiting reasons the kubelet never retries past: the create fails at once. */
const PERMANENT_WAITING_REASONS = new Set([
  'InvalidImageName',
  'ErrImageNeverPull',
  'CreateContainerConfigError',
])

/** Waiting reasons for an image pull the kubelet keeps retrying with back-off. */
const PULL_WAITING_REASONS = new Set(['ErrImagePull', 'ImagePullBackOff'])

/**
 * Pull errors that no retry fixes: the image or tag does not exist, or the registry refused the
 * credentials. The kubelet reports `Failed to pull image "<image>": <runtime error>` for
 * ErrImagePull and `Back-off pulling image "<image>": <previous error>` for ImagePullBackOff
 * (kubernetes `pkg/kubelet/images/image_manager.go`). containerd's resolver phrases a missing
 * reference as `<ref>: not found` (gRPC `code = NotFound`) and a refused credential as
 * `pull access denied, repository does not exist or may require authorization` or `failed to
 * authorize` (containerd `core/remotes/docker/resolver.go`); the registry's own `manifest unknown`,
 * `401 Unauthorized`, and `403 Forbidden` pass through. Anything else (timeouts, 5xx, rate limits)
 * is treated as transient and waited out until the create deadline.
 */
const PERMANENT_PULL_ERROR =
  /code = NotFound|: not found\b|manifest unknown|pull access denied|failed to authorize|authorization failed|401 Unauthorized|403 Forbidden/i

/**
 * The node has no runtime for the pod's RuntimeClass handler: containerd reports
 * `no runtime for "<handler>" is configured`, and older runtimes `RuntimeHandler "<handler>" not
 * supported`, in the kubelet's FailedCreatePodSandBox event.
 */
const MISSING_RUNTIME_HANDLER =
  /no runtime for "[^"]*" is configured|RuntimeHandler "[^"]*" not supported/

/** Rounds to whole seconds (the pod deadline's unit) and caps at the pod's hard lifetime. */
function resolveKubernetesSandboxLifetimeMs(lifetimeMs: number): number {
  return Math.min(Math.ceil(lifetimeMs / 1000) * 1000, SANDBOX_POD_MAX_LIFETIME_MS)
}

function newPodName(): string {
  return `${POD_NAME_PREFIX}${generateShortId(20, POD_NAME_ALPHABET)}`
}

type PodProgress =
  | { state: 'ready'; baseUrl: string }
  | { state: 'pending'; detail?: string; pullError?: string }
  | { state: 'failed'; error: Error }

/**
 * Where a starting pod stands. `failed` when it can no longer become ready: it finished, is being
 * deleted, or a container is stuck on a problem no retry fixes. A transient pull failure stays
 * `pending`, carrying its message for the deadline error. Returned rather than thrown, because it
 * is also evaluated inside the watch callback, whose errors the client discards.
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
  let pullError: string | undefined
  for (const { status, init } of statuses) {
    const waiting = status.state?.waiting
    if (!waiting?.reason) continue
    const variable = init ? 'SANDBOX_K8S_AGENT_IMAGE' : imageVariableFor(kind)
    const message = waiting.message ?? status.image
    const permanent =
      PERMANENT_WAITING_REASONS.has(waiting.reason) ||
      (PULL_WAITING_REASONS.has(waiting.reason) && PERMANENT_PULL_ERROR.test(message))
    if (permanent) {
      return {
        state: 'failed',
        error: new KubernetesSandboxConfigError(
          `Sandbox pod ${name} cannot start its ${init ? 'agent installer' : 'sandbox'} container (${waiting.reason}): ${message}. Check that ${variable} names an image that exists, and set SANDBOX_K8S_IMAGE_PULL_SECRET for a private registry.`
        ),
      }
    }
    if (PULL_WAITING_REASONS.has(waiting.reason)) {
      pullError = `${waiting.reason} for ${variable}: ${message}`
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
  const detail = pullError ?? unscheduled?.message ?? pod.status?.message ?? phase
  return { state: 'pending', ...(detail ? { detail } : {}), ...(pullError ? { pullError } : {}) }
}

/** A sandbox-creation failure the node will repeat forever: no runtime for the RuntimeClass. */
function missingRuntimeHandler(events: readonly CoreV1Event[]): CoreV1Event | undefined {
  return events.find(
    (event) =>
      event.reason === 'FailedCreatePodSandBox' && MISSING_RUNTIME_HANDLER.test(event.message ?? '')
  )
}

/** Polls the agent's `/healthz` until it answers as a compatible agent or `signal` aborts. */
async function waitForAgent(client: SandboxAgentClient, signal: AbortSignal): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    const healthy = await client.checkHealth(signal, HEALTH_REQUEST_TIMEOUT_MS)
    if (healthy) return
    if (healthy === false) {
      throw new KubernetesSandboxConfigError(
        "The sandbox agent does not speak this Sim release's protocol, or something else (such as a proxy) answered in its place. Set SANDBOX_K8S_AGENT_IMAGE to the agent image of this release (or unset it to use the default)."
      )
    }
    await interruptibleSleep(backoffWithJitter(attempt, null, HEALTH_BACKOFF), signal)
  }
}

/** What every provider call works through, resolved once per provider. */
interface ClusterAccess {
  settings: KubernetesSandboxSettings
  cluster: SandboxCluster
  guard: IsolationGuard
}

/** The live, unexpired session pods a lookup may consider, before the lease is applied. */
interface SessionCandidates {
  /** Oldest pod with enough time left before its cap, if any. */
  pod: V1Pod | null
  /** Live pods too close to their hard deadline to be reused; the lookup retires them. */
  exhausted: V1Pod[]
}

/**
 * Sorts a session's pods into the one to reconnect to and the ones near their 24-hour cap. A pod
 * qualifies when it is running, reachable, not retired, before its `sim.ai/expires-at`, started
 * with the token this deployment derives for it (a pod from before a secret rotation can never
 * authenticate), and running under the configured RuntimeClass (unless the operator accepted a
 * shared kernel), so a pod from an older, weaker configuration is never reused.
 *
 * A qualifying pod is reused while its cap leaves at least the lease, or
 * {@link SESSION_REUSE_FLOOR_MS} when the lease is longer: the cap, not a new pod, ends a run that
 * outlasts it. Of those, the oldest wins, so concurrent creates that raced converge on one.
 */
function selectSessionPods(
  pods: readonly V1Pod[],
  options: {
    nowMs: number
    leaseMs: number
    settings: KubernetesSandboxSettings
  }
): SessionCandidates {
  const live = pods.filter((pod) => {
    const name = pod.metadata?.name
    if (!name || pod.metadata?.deletionTimestamp || pod.status?.phase !== 'Running') return false
    if (isRetiredPod(pod)) return false
    if (!agentBaseUrl(pod)) return false
    const expiresAtMs = podExpiresAtMs(pod)
    if (expiresAtMs === null || expiresAtMs <= options.nowMs) return false
    if (
      !options.settings.allowUnisolated &&
      pod.spec?.runtimeClassName !== options.settings.runtimeClassName
    ) {
      return false
    }
    return podTokenDigest(pod) === podAgentCredentials(options.settings.tokenSecret, name).digest
  })
  const neededMs = Math.min(options.leaseMs, SESSION_REUSE_FLOOR_MS)
  const servesLease = (pod: V1Pod) => {
    const hardDeadlineMs = podHardDeadlineMs(pod)
    return hardDeadlineMs !== null && hardDeadlineMs >= options.nowMs + neededMs
  }
  const usable = live.filter(servesLease)
  usable.sort(
    (a, b) =>
      new Date(a.metadata?.creationTimestamp ?? 0).getTime() -
        new Date(b.metadata?.creationTimestamp ?? 0).getTime() ||
      compareStrings(a.metadata?.name ?? '', b.metadata?.name ?? '')
  )
  return { pod: usable[0] ?? null, exhausted: live.filter((pod) => !servesLease(pod)) }
}

/**
 * The Kubernetes sandbox provider: one pod per sandbox, reached over its agent's HTTP API on the
 * pod network (see {@link agentBaseUrl} for that transport's trust model). It keeps no
 * per-sandbox state in memory. A pod's labels, its `sim.ai/expires-at` annotation, and a token
 * derived from its name are everything a replica needs, so any app replica can reconnect to a
 * session, stop its commands, or reap it.
 *
 * It runs only in the Sim app process. Trigger.dev workers cannot reach pod IPs or the cluster
 * API, and a self-hosted deployment without `TRIGGER_DEV_ENABLED` already runs executions in the
 * app, on the database-backed job queue.
 */
export function createKubernetesSandboxProvider(): SandboxProvider {
  let access: Promise<ClusterAccess> | null = null

  /**
   * The settings, cluster client, and isolation guard, resolved on first use and kept for the
   * life of the provider. A failure is not kept, so fixing the configuration takes effect on the
   * next call.
   */
  function open(): Promise<ClusterAccess> {
    if (isInsideTriggerRun()) {
      throw new KubernetesSandboxConfigError(
        'Kubernetes sandboxes run only from the Sim app, not from Trigger.dev workers, which cannot reach sandbox pods. Leave TRIGGER_DEV_ENABLED unset so executions run in the app on the database-backed job queue.'
      )
    }
    if (access) return access
    const opening = (async () => {
      const settings = readKubernetesSandboxSettings(env)
      const cluster = await openSandboxCluster(await loadDefaultKubeConfig(), settings.namespace)
      return { settings, cluster, guard: new IsolationGuard(cluster, settings) }
    })()
    access = opening
    opening.catch(() => {
      if (access === opening) access = null
    })
    return opening
  }

  /** Deletes pods a failed create may have left behind; the reaper catches any this misses. */
  async function discardPods(cluster: SandboxCluster, names: Iterable<string>): Promise<void> {
    const pending = [...names]
    const outcomes = await Promise.allSettled(pending.map((name) => cluster.deletePod(name)))
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') return
      logger.warn('Failed to delete a sandbox pod that did not start; the reaper retries', {
        name: pending[index],
        error: getErrorMessage(outcome.reason),
      })
    })
  }

  /**
   * Creates the pod, retrying throttling and unanswered requests. A retry after a request that may
   * have reached the API server reuses the pod name, so a 409 then is our own pod, recognised by
   * its token digest; a 409 on a fresh name is a collision and takes a new one. When the create
   * fails for good, any pod an unanswered attempt may have made is deleted.
   */
  async function createPod(
    cluster: SandboxCluster,
    settings: KubernetesSandboxSettings,
    build: (name: string, tokenDigest: string) => V1Pod,
    signal: AbortSignal
  ): Promise<{ pod: V1Pod; name: string; token: string }> {
    let name = newPodName()
    const maybeCreated = new Set<string>()
    try {
      for (let attempt = 1; ; attempt++) {
        const { token, digest } = podAgentCredentials(settings.tokenSecret, name)
        try {
          return { pod: await cluster.createPod(build(name, digest), { signal }), name, token }
        } catch (error) {
          if (!(error instanceof KubernetesApiError)) {
            // An aborted request may still have reached the API server.
            if (signal.aborted) maybeCreated.add(name)
            throw error
          }
          const { failure } = error
          if (failure.status === 409) {
            if (maybeCreated.has(name)) {
              const existing = await cluster.readPod(name, { signal })
              if (existing && podTokenDigest(existing) === digest) {
                return { pod: existing, name, token }
              }
              maybeCreated.delete(name)
            }
            if (attempt >= MAX_CREATE_ATTEMPTS) throw toPodCreateError(failure, settings.namespace)
            name = newPodName()
            continue
          }
          if (attempt >= MAX_CREATE_ATTEMPTS || !isRetryableKubernetesFailure(failure)) {
            throw toPodCreateError(failure, settings.namespace)
          }
          if (failure.status !== 429) maybeCreated.add(name)
          logger.warn('Sandbox pod create failed; retrying', { attempt, status: failure.status })
          await interruptibleSleep(
            backoffWithJitter(attempt, parseRetryAfter(failure.retryAfter ?? null), CREATE_BACKOFF),
            signal
          )
          signal.throwIfAborted()
        }
      }
    } catch (error) {
      await discardPods(cluster, maybeCreated)
      throw error
    }
  }

  /**
   * Follows the pod with a watch until it runs, then waits for its agent; bounded by `signal`.
   * A watch that ends without news is re-read and re-watched after a back-off, so an API server
   * that refuses or drops watches is never hammered. After each re-read of a scheduled pod, its
   * events are checked for a node that has no runtime for the RuntimeClass, which never clears.
   */
  async function waitUntilReady(
    cluster: SandboxCluster,
    created: { pod: V1Pod; name: string; token: string },
    kind: SandboxKind,
    settings: KubernetesSandboxSettings,
    signal: AbortSignal
  ): Promise<{ pod: V1Pod; baseUrl: string }> {
    const { name } = created
    let pod = created.pod
    let detail: string | undefined
    let pullError: string | undefined
    const observe = (update: V1Pod): PodProgress => {
      pod = update
      const progress = podProgress(update, kind)
      if (progress.state === 'pending') {
        detail = progress.detail
        pullError = progress.pullError ?? pullError
      }
      return progress
    }
    try {
      for (let quietEnds = 0; ; ) {
        const progress = observe(pod)
        if (progress.state === 'failed') throw progress.error
        if (progress.state === 'ready') {
          await waitForAgent(new SandboxAgentClient(progress.baseUrl, created.token), signal)
          return { pod, baseUrl: progress.baseUrl }
        }
        const end = await cluster.watchPod(
          name,
          pod.metadata?.resourceVersion,
          (update) => observe(update).state !== 'pending',
          signal
        )
        if (end === 'deleted') throw new Error(`Sandbox pod ${name} was deleted while starting`)
        if (end === 'matched') {
          quietEnds = 0
          continue
        }
        quietEnds++
        await interruptibleSleep(backoffWithJitter(quietEnds, null, WATCH_BACKOFF), signal)
        signal.throwIfAborted()
        const latest = await cluster.readPod(name, { signal })
        if (!latest) throw new Error(`Sandbox pod ${name} was deleted while starting`)
        pod = latest
        const { runtimeClassName } = settings
        if (runtimeClassName && latest.spec?.nodeName && latest.status?.phase === 'Pending') {
          const failure = missingRuntimeHandler(
            (await cluster.listPodEvents(name, { signal })) ?? []
          )
          if (failure) {
            throw new KubernetesSandboxConfigError(
              `Node ${latest.spec.nodeName} cannot run RuntimeClass "${runtimeClassName}" (SANDBOX_K8S_RUNTIME_CLASS): ${failure.message}. Install the runtime on every node the class schedules to, or give the RuntimeClass a nodeSelector for the nodes that have it.`
            )
          }
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error
      const reached = agentBaseUrl(pod)
      throw new KubernetesSandboxCapacityError(
        reached
          ? `Sandbox pod ${name} is running but Sim could not reach its agent at ${reached}. ${AGENT_PATH_HINT}`
          : pullError
            ? `Sandbox pod ${name} could not pull its image before its create deadline (${pullError}). Check the registry is reachable from the nodes.`
            : `Sandbox pod ${name} did not start before its create deadline${detail ? ` (${detail})` : ''}. The cluster may be out of capacity for sandboxes.`,
        { cause: error }
      )
    }
  }

  function connect(
    cluster: SandboxCluster,
    target: { pod: V1Pod; name: string; baseUrl: string; token: string },
    options: { language?: CodeLanguage; sessionKey?: string; expiresAtMs: number }
  ): SandboxHandle {
    const { pod, name, baseUrl, token } = target
    return createAgentSandboxHandle({
      sandboxId: name,
      baseUrl,
      token,
      expiresAtMs: options.expiresAtMs,
      maxExpiresAtMs: podHardDeadlineMs(pod) ?? Date.now() + SANDBOX_POD_MAX_LIFETIME_MS,
      // Recorded on the pod before the agent hears of it, so the reaper, which reads only the
      // annotation, never deletes a pod whose agent was told to stay up. Only ever raised: another
      // handle on the same session pod may already have recorded a later deadline.
      beforeLifetimeExtended: (expiresAtMs) => cluster.extendExpiresAt(name, expiresAtMs),
      ...(options.sessionKey !== undefined ? { sessionKey: options.sessionKey } : {}),
      ...(options.language ? { language: options.language } : {}),
      kill: () => cluster.deletePod(name),
    })
  }

  return {
    id: 'kubernetes',
    dependencyStrategy: 'runtime',
    resolveLifetimeMs: resolveKubernetesSandboxLifetimeMs,

    async create(kind: SandboxKind, options?: CreateSandboxOptions): Promise<SandboxHandle> {
      const { settings, cluster, guard } = await open()
      const image = imageFor(kind, settings, options?.imageRef)
      const lifetimeMs = resolveKubernetesSandboxLifetimeMs(
        options?.lifetimeMs ?? DEFAULT_SANDBOX_LIFETIME_MS
      )
      const requestedAtMs = Date.now()
      const expiresAtMs = requestedAtMs + lifetimeMs
      const deadline = AbortSignal.timeout(Math.max(1, Math.min(CREATE_TIMEOUT_MS, lifetimeMs)))
      await guard.assertIsolated(deadline)

      const sessionLabel = options?.sessionKey ? sessionLabelValue(options.sessionKey) : undefined
      logger.info('Creating Kubernetes sandbox pod', { kind, image, namespace: settings.namespace })
      options?.onProviderRequestStarted?.(requestedAtMs)
      const created = await createPod(
        cluster,
        settings,
        (name, tokenDigest) =>
          buildSandboxPod({
            name,
            kind,
            image,
            settings,
            tokenDigest,
            expiresAtMs,
            ...(sessionLabel ? { sessionLabel } : {}),
          }),
        deadline
      )
      try {
        const ready = await waitUntilReady(cluster, created, kind, settings, deadline)
        return connect(
          cluster,
          { ...ready, name: created.name, token: created.token },
          {
            ...(options?.language ? { language: options.language } : {}),
            ...(options?.sessionKey ? { sessionKey: options.sessionKey } : {}),
            expiresAtMs: podExpiresAtMs(ready.pod) ?? expiresAtMs,
          }
        )
      } catch (error) {
        await discardPods(cluster, [created.name])
        throw error
      }
    },

    async findSessionSandbox(
      key: string,
      options: { language?: CodeLanguage; lifetimeMs?: number }
    ): Promise<SandboxHandle | null> {
      const { settings, cluster, guard } = await open()
      // A pod started while the operator accepted a shared kernel names the same RuntimeClass, so
      // a session is reused only while new pods could be created too.
      await guard.assertIsolated()
      const { pod, exhausted } = selectSessionPods(
        await cluster.listPods(`${MANAGED_SELECTOR},${SESSION_LABEL}=${sessionLabelValue(key)}`),
        { nowMs: Date.now(), leaseMs: options.lifetimeMs ?? 0, settings }
      )
      // A pod too close to its cap is retired rather than left eligible for shorter leases, so
      // the session's files never split across two pods. Retiring only marks it: commands still
      // running there keep its deadline, and the reaper deletes it once that passes. A pod that
      // could not be retired fails the lookup, since a later, shorter lease would pick it again.
      await Promise.all(
        exhausted.flatMap((retired) => {
          const name = retired.metadata?.name
          return name ? [cluster.retirePod(name)] : []
        })
      )
      const name = pod?.metadata?.name
      const baseUrl = pod ? agentBaseUrl(pod) : null
      if (!pod || !name || !baseUrl) return null
      const { token } = podAgentCredentials(settings.tokenSecret, name)
      const client = new SandboxAgentClient(baseUrl, token)
      try {
        await waitForAgent(client, AbortSignal.timeout(SESSION_AGENT_TIMEOUT_MS))
      } catch (error) {
        if (error instanceof KubernetesSandboxConfigError) throw error
        throw new Error(
          `Session sandbox pod ${name} is running but its agent does not answer. ${AGENT_PATH_HINT}`,
          { cause: error }
        )
      }
      // The annotation is raised before the agent hears of an extension, so an extension whose
      // agent request failed leaves it ahead of the agent's real deadline. Taking the earlier of
      // the two keeps `outlives` honest, and a too-short deadline is simply extended again.
      const sentAtMs = Date.now()
      const agentDeadlineMs = sentAtMs + (await client.remainingLifetimeMs())
      return connect(
        cluster,
        { pod, name, baseUrl, token },
        {
          ...(options.language ? { language: options.language } : {}),
          sessionKey: key,
          expiresAtMs: Math.min(podExpiresAtMs(pod) ?? agentDeadlineMs, agentDeadlineMs),
        }
      )
    },

    async stopSessionProcess(process: SessionProcessIdentity, signal: AbortSignal): Promise<void> {
      const { settings, cluster } = await open()
      const pod = await cluster.readPod(process.sandboxId, { signal })
      const baseUrl = pod ? agentBaseUrl(pod) : null
      const { token, digest } = podAgentCredentials(settings.tokenSecret, process.sandboxId)
      // Only the session's own running, Sim-made pod can still hold the process; anything else
      // means the recorded sandbox is gone.
      if (
        !pod ||
        !baseUrl ||
        pod.status?.phase !== 'Running' ||
        !isSimManagedPod(pod) ||
        pod.metadata?.labels?.[SESSION_LABEL] !== sessionLabelValue(process.sessionKey)
      ) {
        return
      }
      // A pod started before a secret rotation can no longer be asked to stop, yet may still be
      // running the command. Deleting it is the only stop left; the receipt stays open until a
      // later attempt finds the pod gone.
      if (podTokenDigest(pod) !== digest) {
        await cluster.deletePod(process.sandboxId, { signal })
        throw new Error('Sandbox command exit is unconfirmed until its pre-rotation pod is gone')
      }
      // The agent tombstones a key it has not seen, so a recorded command whose start never
      // arrived is confirmed too; only an unanswered or unconfirmed stop leaves the receipt open.
      const stopped = await new SandboxAgentClient(baseUrl, token).stopProcess(
        process.id,
        0,
        signal
      )
      if (!stopped) throw new Error('Sandbox command exit is unconfirmed')
    },

    async reapExpiredSandboxes(deadline: AbortSignal) {
      const { cluster } = await open()
      return reapSandboxPods(cluster, deadline)
    },
  }
}

/** The provider selected by `SANDBOX_PROVIDER=kubernetes`. Inert until a sandbox is requested. */
export const kubernetesProvider = createKubernetesSandboxProvider()
