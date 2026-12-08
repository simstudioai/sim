/**
 * The Kubernetes sandbox provider. How it is laid out:
 *
 * - `provider.ts` (this file): the {@link SandboxProvider} methods, which open the cluster once
 *   and hand callers an agent handle.
 * - `startup.ts`: creating a pod and following it until its agent answers.
 * - `network-gate.ts`, `gate-listener.ts`: holding a new pod until its NetworkPolicy is enforced.
 * - `session-pods.ts`: which session pod a lookup reuses and which it retires.
 * - `cluster.ts`: the namespaced API calls (through `bun-tls.ts` under Bun); `pod.ts`: the pod
 *   spec and what is read back from a pod; `isolation.ts`: the RuntimeClass check;
 *   `reaper.ts`: deleting finished and expired pods; `settings.ts`, `token.ts`, `errors.ts`.
 * - `../agent/*`: the handle, client, and command streaming over the agent's HTTP protocol, shared
 *   with any control plane that runs the agent.
 *
 * @packageDocumentation
 */
import { setTimeout as delay } from 'node:timers/promises'
import type { V1Pod } from '@kubernetes/client-node'
import { createLogger } from '@sim/logger'
import { env } from '@/lib/core/config/env'
import { isInsideTriggerRun } from '@/lib/core/config/trigger-runtime'
import type { CodeLanguage } from '@/lib/execution/languages'
import { SandboxAgentClient } from '@/lib/execution/remote-sandbox/agent/client'
import { createAgentSandboxHandle } from '@/lib/execution/remote-sandbox/agent/handle'
import {
  loadDefaultKubeConfig,
  openSandboxCluster,
  type SandboxCluster,
  usesInClusterCredentials,
} from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { IsolationGuard } from '@/lib/execution/remote-sandbox/kubernetes/isolation'
import {
  NetworkPolicyNotEnforcedError,
  openNetworkGate,
} from '@/lib/execution/remote-sandbox/kubernetes/network-gate'
import {
  agentBaseUrl,
  buildSandboxPod,
  isSimManagedPod,
  MANAGED_SELECTOR,
  podExpiresAtMs,
  podHardDeadlineMs,
  podNetworkGate,
  podTokenDigest,
  SANDBOX_POD_MAX_LIFETIME_MS,
  SESSION_LABEL,
} from '@/lib/execution/remote-sandbox/kubernetes/pod'
import { reapSandboxPods } from '@/lib/execution/remote-sandbox/kubernetes/reaper'
import { selectSessionPods } from '@/lib/execution/remote-sandbox/kubernetes/session-pods'
import {
  imageFor,
  type KubernetesSandboxSettings,
  readKubernetesSandboxSettings,
} from '@/lib/execution/remote-sandbox/kubernetes/settings'
import {
  AGENT_PATH_HINT,
  createPod,
  discardPods,
  waitForAgent,
  waitUntilReady,
} from '@/lib/execution/remote-sandbox/kubernetes/startup'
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

/**
 * Longest a session lookup waits for a running pod's agent to answer: another replica's create
 * can still be bringing it up. A pod whose agent stays silent fails the lookup.
 */
const SESSION_AGENT_TIMEOUT_MS = 15_000

/** How often a terminated session pod is re-read until it is gone (its grace period is 5s). */
const TERMINATED_POD_POLL_MS = 250

/** Rounds to whole seconds (the pod deadline's unit) and caps at the pod's hard lifetime. */
function resolveKubernetesSandboxLifetimeMs(lifetimeMs: number): number {
  return Math.min(Math.ceil(lifetimeMs / 1000) * 1000, SANDBOX_POD_MAX_LIFETIME_MS)
}

/** What every provider call works through, resolved once per provider. */
interface ClusterAccess {
  settings: KubernetesSandboxSettings
  cluster: SandboxCluster
  guard: IsolationGuard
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
      const kubeConfig = await loadDefaultKubeConfig()
      // Outside the cluster the gate's answer means nothing: traffic from a node can bypass
      // NetworkPolicy, and a pod may have no route back to Sim.
      if (!env.SANDBOX_K8S_NETWORK_GATE?.trim() && !usesInClusterCredentials()) {
        throw new KubernetesSandboxConfigError(
          'Sim is not running in the sandbox cluster with its own service account, so it cannot assume its NetworkPolicy check is meaningful here. Set SANDBOX_K8S_NETWORK_GATE: off skips the check and accepts unenforced policy; enforce or ingress run it, where pods can reach Sim directly.'
        )
      }
      const cluster = await openSandboxCluster(kubeConfig, settings.namespace)
      return { settings, cluster, guard: new IsolationGuard(cluster, settings) }
    })()
    access = opening
    opening.catch(() => {
      if (access === opening) access = null
    })
    return opening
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
      ...(pod.status?.podIP ? { podAddress: pod.status.podIP } : {}),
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
      options?.onProviderRequestStarted?.(requestedAtMs)
      const createStartedAt = performance.now()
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
      const acceptedMs = Math.round(performance.now() - createStartedAt)
      try {
        const { timings, ...ready } = await waitUntilReady(
          cluster,
          created,
          kind,
          settings,
          deadline,
          createStartedAt
        )
        let gateMs: number | undefined
        if (settings.networkGate !== 'off') {
          const gateStartedAt = performance.now()
          await openNetworkGate(
            ready.pod,
            new SandboxAgentClient(ready.baseUrl, created.token),
            settings.networkGate,
            deadline
          )
          gateMs = Math.round(performance.now() - gateStartedAt)
        }
        logger.info('Kubernetes sandbox pod ready', {
          name: created.name,
          kind,
          image,
          namespace: settings.namespace,
          acceptedMs,
          ...timings,
          ...(gateMs !== undefined ? { gateMs } : {}),
        })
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
      // One deadline covers the health check and the lifetime read, so an agent that answers the
      // first but hangs on the second still fails the lookup in time. A pod another replica is
      // still gating has the gate's own limit between them.
      let lookupDeadline = AbortSignal.timeout(SESSION_AGENT_TIMEOUT_MS)
      let agentDeadlineMs: number
      try {
        await waitForAgent(client, lookupDeadline)
        if (
          podNetworkGate(pod) !== 'off' &&
          !(await client.networkGate({}, lookupDeadline, SESSION_AGENT_TIMEOUT_MS))
        ) {
          await openNetworkGate(pod, client, settings.networkGate, new AbortController().signal)
          lookupDeadline = AbortSignal.timeout(SESSION_AGENT_TIMEOUT_MS)
        }
        // The annotation is raised before the agent hears of an extension, so an extension whose
        // agent request failed leaves it ahead of the agent's real deadline. Taking the earlier of
        // the two keeps `outlives` honest, and a too-short deadline is simply extended again.
        const sentAtMs = Date.now()
        agentDeadlineMs = sentAtMs + (await client.remainingLifetimeMs(lookupDeadline))
      } catch (error) {
        // Nothing has run behind a closed gate, and its creator may be gone.
        if (error instanceof NetworkPolicyNotEnforcedError) await discardPods(cluster, [name])
        if (error instanceof KubernetesSandboxConfigError) throw error
        throw new Error(
          `Session sandbox pod ${name} is running but its agent does not answer. ${AGENT_PATH_HINT}`,
          { cause: error }
        )
      }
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

    async terminateSessionSandbox(
      target: Pick<SessionProcessIdentity, 'sandboxId' | 'sessionKey'>,
      signal: AbortSignal
    ): Promise<void> {
      const { cluster } = await open()
      const pod = await cluster.readPod(target.sandboxId, { signal })
      // Another session's pod, or one Sim did not make, was never this workbench.
      if (
        !pod ||
        !isSimManagedPod(pod) ||
        pod.metadata?.labels?.[SESSION_LABEL] !== sessionLabelValue(target.sessionKey)
      ) {
        return
      }
      await cluster.deletePod(target.sandboxId, { signal })
      // Deletion is graceful, so the commands are ended only once the pod itself is gone.
      while (await cluster.readPod(target.sandboxId, { signal })) {
        await delay(TERMINATED_POD_POLL_MS, undefined, { signal })
      }
    },

    async reapExpiredSandboxes(deadline: AbortSignal) {
      const { cluster } = await open()
      return reapSandboxPods(cluster, deadline)
    },
  }
}

/** The provider selected by `SANDBOX_PROVIDER=kubernetes`. Inert until a sandbox is requested. */
export const kubernetesProvider = createKubernetesSandboxProvider()
