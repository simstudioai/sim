/**
 * Bringing a sandbox pod up: creating it (with retries that recognise its own pod), following it
 * to Running, diagnosing a pod that can never start, and waiting for its agent to answer.
 *
 * @packageDocumentation
 */
import type { CoreV1Event, V1Pod } from '@kubernetes/client-node'
import { createLogger } from '@sim/logger'
import { SANDBOX_AGENT_PORT } from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { generateShortId } from '@sim/utils/id'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { SandboxAgentClient } from '@/lib/execution/remote-sandbox/agent/client'
import {
  KubernetesApiError,
  type SandboxCluster,
} from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import {
  isRetryableKubernetesFailure,
  KubernetesSandboxCapacityError,
  KubernetesSandboxConfigError,
  toPodCreateError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import {
  agentBaseUrl,
  podTokenDigest,
  SANDBOX_CONTAINER_NAME,
} from '@/lib/execution/remote-sandbox/kubernetes/pod'
import {
  imageVariableFor,
  type KubernetesSandboxSettings,
} from '@/lib/execution/remote-sandbox/kubernetes/settings'
import { podAgentCredentials } from '@/lib/execution/remote-sandbox/kubernetes/token'
import type { SandboxKind } from '@/lib/execution/remote-sandbox/types'

const logger = createLogger('KubernetesSandboxStartup')

const MAX_CREATE_ATTEMPTS = 3
const CREATE_BACKOFF = { baseMs: 500, maxMs: 5_000 }
/** Pause before re-watching a pod whose watch ended without news; an API outage must not spin. */
const WATCH_BACKOFF = { baseMs: 250, maxMs: 5_000 }
/** Short and capped low: the agent listens within moments of its container starting. */
const HEALTH_BACKOFF = { baseMs: 50, maxMs: 250 }
const HEALTH_REQUEST_TIMEOUT_MS = 2_000

/** Names what could stand between Sim and a pod's agent, for errors about an unreachable one. */
export const AGENT_PATH_HINT = `Check that a NetworkPolicy lets Sim's pods reach the sandbox namespace on the agent port (TCP ${SANDBOX_AGENT_PORT}), and that no proxy or service mesh intercepts Sim's traffic to pod IPs.`

/**
 * How long a running sandbox container may go without its agent answering before the create
 * fails as a configuration error. The agent listens within moments of its container starting, so
 * a minute of silence means the network path is blocked, not that the cluster is busy.
 */
const AGENT_UNREACHABLE_MS = 60_000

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

function newPodName(): string {
  return `${POD_NAME_PREFIX}${generateShortId(20, POD_NAME_ALPHABET)}`
}

type PodProgress =
  | { state: 'ready'; baseUrl: string }
  | { state: 'pending'; detail?: string; pullError?: string }
  | { state: 'failed'; error: Error }

function isSandboxContainerRunning(pod: V1Pod): boolean {
  return Boolean(
    pod.status?.containerStatuses?.some(
      (status) => status.name === SANDBOX_CONTAINER_NAME && status.state?.running
    )
  )
}

/**
 * How each of the pod's containers ended, such as `sim-agent terminated: OOMKilled (exit 137)`.
 * A pod whose init container fails carries no pod-level reason, so this is what names the cause.
 */
function terminatedContainers(pod: V1Pod): string {
  return [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])]
    .flatMap(({ name, state }) => {
      const terminated = state?.terminated
      if (!terminated) return []
      const detail = terminated.message?.trim()
      const message = detail ? `: ${detail}` : ''
      return [
        `${name} terminated: ${terminated.reason ?? 'unknown'} (exit ${terminated.exitCode})${message}`,
      ]
    })
    .join('; ')
}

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
    const terminated = terminatedContainers(pod)
    return {
      state: 'failed',
      error: new Error(
        `Sandbox pod ${name} stopped before its agent started (${pod.status?.reason ?? phase}${pod.status?.message ? `: ${pod.status.message}` : ''})${terminated ? `: ${terminated}` : ''}`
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
  const baseUrl = agentBaseUrl(pod)
  if (phase === 'Running' && isSandboxContainerRunning(pod) && baseUrl)
    return { state: 'ready', baseUrl }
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

/**
 * Milliseconds from the first create request to when Sim first saw each startup step: the pod
 * scheduled to a node, its init container done, the sandbox container running, and its agent
 * answering. Pod timestamps have one-second resolution, too coarse for this.
 */
interface PodStartupTimings {
  scheduledMs?: number
  initializedMs?: number
  runningMs?: number
  agentMs?: number
}

/** Polls the agent's `/healthz` until it answers as a compatible agent or `signal` aborts. */
export async function waitForAgent(client: SandboxAgentClient, signal: AbortSignal): Promise<void> {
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

/**
 * Why the sandbox container stopped, when it has: its current or last termination (reason and
 * exit code), or null while it has run without a restart.
 */
function sandboxContainerCrash(pod: V1Pod): string | null {
  const status = pod.status?.containerStatuses?.find(({ name }) => name === SANDBOX_CONTAINER_NAME)
  if (!status) return null
  const stillRunning = Boolean(status.state?.running)
  if (stillRunning && !status.restartCount) return null
  const terminated = status.state?.terminated ?? status.lastState?.terminated
  const reason = terminated
    ? `${terminated.reason ?? 'terminated'}, exit code ${terminated.exitCode}${terminated.message ? `: ${terminated.message}` : ''}`
    : (status.state?.waiting?.reason ?? 'not running')
  return `${reason}; ${status.restartCount ?? 0} restart(s)`
}

/**
 * {@link waitForAgent} for a pod whose sandbox container is running, bounded by `signal` and by
 * {@link AGENT_UNREACHABLE_MS}. When the agent stays silent that long, the pod is re-read: a
 * sandbox container that exited or restarted crashed (a broken image or agent), and one still
 * running without a restart is behind a blocked network path. Neither is fixed by a retry, so
 * both fail as configuration errors rather than waiting out the create deadline as capacity.
 */
async function waitForRunningAgent(
  cluster: SandboxCluster,
  client: SandboxAgentClient,
  signal: AbortSignal,
  name: string,
  baseUrl: string
): Promise<void> {
  const unreachable = new AbortController()
  const timer = setTimeout(() => unreachable.abort(), AGENT_UNREACHABLE_MS)
  try {
    await waitForAgent(client, AbortSignal.any([signal, unreachable.signal]))
  } catch (error) {
    if (signal.aborted || !unreachable.signal.aborted) throw error
    const silent = `Sandbox pod ${name} is running but its agent at ${baseUrl} did not answer within ${AGENT_UNREACHABLE_MS / 1000}s`
    let latest: V1Pod | null
    try {
      latest = await cluster.readPod(name, { signal })
    } catch (readError) {
      throw new KubernetesSandboxConfigError(
        `${silent}, and re-reading the pod to tell a crashed container from a blocked network path failed: ${getErrorMessage(readError)}`,
        { cause: error }
      )
    }
    if (!latest) throw new Error(`Sandbox pod ${name} was deleted while its agent was starting`)
    const crash = sandboxContainerCrash(latest)
    throw new KubernetesSandboxConfigError(
      crash
        ? `Sandbox pod ${name}'s sandbox container stopped before its agent answered (${crash}). Check that the sandbox image runs the agent the init container installs.`
        : `${silent}. ${AGENT_PATH_HINT}`,
      { cause: error }
    )
  } finally {
    clearTimeout(timer)
  }
}

/** Deletes pods a failed create may have left behind; the reaper catches any this misses. */
export async function discardPods(cluster: SandboxCluster, names: Iterable<string>): Promise<void> {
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
export async function createPod(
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
 * The error for a pod the create deadline cut off. A pod still short of a running sandbox
 * container is capacity, which a later attempt may get past. A container that only started
 * running within the last {@link AGENT_UNREACHABLE_MS} may just have run out of time, so it is
 * capacity too, naming the network path in case its agent is unreachable.
 */
function deadlineError(
  pod: V1Pod,
  name: string,
  pullError: string | undefined,
  detail: string | undefined,
  cause: unknown
): Error {
  const reached = isSandboxContainerRunning(pod) ? agentBaseUrl(pod) : null
  return new KubernetesSandboxCapacityError(
    reached
      ? `Sandbox pod ${name} started running just before its create deadline and its agent at ${reached} had not answered yet. ${AGENT_PATH_HINT}`
      : pullError
        ? `Sandbox pod ${name} could not pull its image before its create deadline (${pullError}). Check the registry is reachable from the nodes.`
        : `Sandbox pod ${name} did not start before its create deadline${detail ? ` (${detail})` : ''}. The cluster may be out of capacity for sandboxes.`,
    { cause }
  )
}

/**
 * Follows the pod with a watch until it runs, then waits for its agent; bounded by `signal`.
 * A watch that ends without news is re-read and re-watched after a back-off, so an API server
 * that refuses or drops watches is never hammered. After each re-read of a scheduled pod, its
 * events are checked for a node that has no runtime for the RuntimeClass, which never clears.
 * `startedAt` is the `performance.now()` of the first create request, which the timings count from.
 */
export async function waitUntilReady(
  cluster: SandboxCluster,
  created: { pod: V1Pod; name: string; token: string },
  kind: SandboxKind,
  settings: KubernetesSandboxSettings,
  signal: AbortSignal,
  startedAt: number
): Promise<{ pod: V1Pod; baseUrl: string; timings: PodStartupTimings }> {
  const { name } = created
  let pod = created.pod
  let detail: string | undefined
  let pullError: string | undefined
  const timings: PodStartupTimings = {}
  const mark = (step: keyof PodStartupTimings) => {
    timings[step] ??= Math.round(performance.now() - startedAt)
  }
  const observe = (update: V1Pod): PodProgress => {
    pod = update
    if (update.spec?.nodeName) mark('scheduledMs')
    if (update.status?.conditions?.some((c) => c.type === 'Initialized' && c.status === 'True')) {
      mark('initializedMs')
    }
    if (isSandboxContainerRunning(update)) mark('runningMs')
    const progress = podProgress(update, kind)
    if (progress.state === 'pending') {
      detail = progress.detail
      pullError = progress.pullError ?? pullError
    }
    return progress
  }
  try {
    for (let quietEnds = 0; ;) {
      const progress = observe(pod)
      if (progress.state === 'failed') throw progress.error
      if (progress.state === 'ready') {
        await waitForRunningAgent(
          cluster,
          new SandboxAgentClient(progress.baseUrl, created.token),
          signal,
          name,
          progress.baseUrl
        )
        mark('agentMs')
        return { pod, baseUrl: progress.baseUrl, timings }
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
        const failure = missingRuntimeHandler((await cluster.listPodEvents(name, { signal })) ?? [])
        if (failure) {
          throw new KubernetesSandboxConfigError(
            `Node ${latest.spec.nodeName} cannot run RuntimeClass "${runtimeClassName}" (SANDBOX_K8S_RUNTIME_CLASS): ${failure.message}. Install the runtime on every node the class schedules to, or give the RuntimeClass a nodeSelector for the nodes that have it.`
          )
        }
      }
    }
  } catch (error) {
    const failure = signal.aborted ? deadlineError(pod, name, pullError, detail, error) : error
    logger.warn('Kubernetes sandbox pod did not start', {
      name,
      ...timings,
      error: getErrorMessage(failure),
    })
    throw failure
  }
}
