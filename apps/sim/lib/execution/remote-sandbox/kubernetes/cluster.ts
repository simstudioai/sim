import type { CoreV1Api, KubeConfig, NodeV1Api, V1Pod, Watch } from '@kubernetes/client-node'
import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import {
  describeKubernetesApiFailure,
  isRetryableKubernetesFailure,
  type KubernetesApiFailure,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { EXPIRES_AT_ANNOTATION } from '@/lib/execution/remote-sandbox/kubernetes/pod'

const logger = createLogger('KubernetesSandboxCluster')

const MAX_ATTEMPTS = 3
const RETRY_BACKOFF = { baseMs: 250, maxMs: 4_000 }
/** One page of a pod listing; sessions and the reaper page through larger sets. */
const LIST_PAGE_SIZE = 500
/** Server-side bound on one watch request; the waiter re-reads and re-watches after it. */
const WATCH_TIMEOUT_SECONDS = 30

/** A failed Kubernetes API call, carrying the parsed status for callers to map. */
export class KubernetesApiError extends Error {
  constructor(
    readonly operation: string,
    readonly failure: KubernetesApiFailure,
    options?: ErrorOptions
  ) {
    super(`Kubernetes ${operation} failed: ${failure.message}`, options)
    this.name = 'KubernetesApiError'
  }
}

/** True when `error` is a {@link KubernetesApiError} with HTTP `status`. */
export function isKubernetesStatus(error: unknown, status: number): boolean {
  return error instanceof KubernetesApiError && error.failure.status === status
}

/**
 * Runs one API call, retrying a throttled, unavailable, or unanswered request a bounded number of
 * times. Only idempotent operations are passed in with retries on; a create handles its own.
 */
async function callApi<T>(operation: string, call: () => Promise<T>, retry: boolean): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call()
    } catch (error) {
      const failure = describeKubernetesApiFailure(error)
      if (!retry || attempt >= MAX_ATTEMPTS || !isRetryableKubernetesFailure(failure)) {
        throw new KubernetesApiError(operation, failure, { cause: error })
      }
      logger.warn('Kubernetes API request failed; retrying', {
        operation,
        attempt,
        status: failure.status,
      })
      await sleep(
        backoffWithJitter(attempt, parseRetryAfter(failure.retryAfter ?? null), RETRY_BACKOFF)
      )
    }
  }
}

/**
 * The cluster operations the sandbox provider performs, scoped to one namespace. Every method
 * maps to one API verb the sandbox Role grants: pods create/get/list/watch/delete/patch, plus
 * runtimeclasses get.
 */
export interface SandboxCluster {
  readonly namespace: string
  /** The RuntimeClass's handler, or null when no such RuntimeClass exists. */
  readRuntimeClassHandler(name: string): Promise<string | null>
  /** Creates the pod once, without retrying; the caller decides what a failure means. */
  createPod(pod: V1Pod): Promise<V1Pod>
  /** Null when the pod does not exist. */
  readPod(name: string): Promise<V1Pod | null>
  /** Every pod matching the label selector, across pages. */
  listPods(labelSelector: string): Promise<V1Pod[]>
  /**
   * Streams the pod's updates from `resourceVersion` until `onUpdate` returns true, the watch
   * ends (resolving false), or `signal` aborts.
   */
  watchPod(
    name: string,
    resourceVersion: string | undefined,
    onUpdate: (pod: V1Pod) => boolean,
    signal: AbortSignal
  ): Promise<boolean>
  setExpiresAt(name: string, expiresAtMs: number): Promise<void>
  /** Resolves when the pod is gone or was never there. */
  deletePod(name: string): Promise<void>
}

class ClientSandboxCluster implements SandboxCluster {
  constructor(
    readonly namespace: string,
    private readonly core: CoreV1Api,
    private readonly node: NodeV1Api,
    private readonly watcher: Watch,
    private readonly mergePatch: Awaited<ReturnType<typeof loadPatchOptions>>
  ) {}

  async readRuntimeClassHandler(name: string): Promise<string | null> {
    try {
      const runtimeClass = await callApi(
        'RuntimeClass read',
        () => this.node.readRuntimeClass({ name }),
        true
      )
      return runtimeClass.handler
    } catch (error) {
      if (isKubernetesStatus(error, 404)) return null
      throw error
    }
  }

  createPod(pod: V1Pod): Promise<V1Pod> {
    return callApi(
      'pod create',
      () => this.core.createNamespacedPod({ namespace: this.namespace, body: pod }),
      false
    )
  }

  async readPod(name: string): Promise<V1Pod | null> {
    try {
      return await callApi(
        'pod read',
        () => this.core.readNamespacedPod({ name, namespace: this.namespace }),
        true
      )
    } catch (error) {
      if (isKubernetesStatus(error, 404)) return null
      throw error
    }
  }

  async listPods(labelSelector: string): Promise<V1Pod[]> {
    const pods: V1Pod[] = []
    let continueToken: string | undefined
    do {
      const page = await callApi(
        'pod list',
        () =>
          this.core.listNamespacedPod({
            namespace: this.namespace,
            labelSelector,
            limit: LIST_PAGE_SIZE,
            ...(continueToken ? { _continue: continueToken } : {}),
          }),
        true
      )
      pods.push(...page.items)
      continueToken = page.metadata?._continue || undefined
    } while (continueToken)
    return pods
  }

  async watchPod(
    name: string,
    resourceVersion: string | undefined,
    onUpdate: (pod: V1Pod) => boolean,
    signal: AbortSignal
  ): Promise<boolean> {
    signal.throwIfAborted()
    let settled = false
    let finish: (matched: boolean) => void = () => {}
    let fail: (error: unknown) => void = () => {}
    const outcome = new Promise<boolean>((resolve, reject) => {
      finish = (matched) => {
        settled = true
        resolve(matched)
      }
      fail = (error) => {
        settled = true
        reject(error)
      }
    })
    // Observed by the `await` below; this only keeps an abort during connect from reporting as
    // an unhandled rejection before that.
    outcome.catch(() => {})
    let controller: AbortController | undefined
    const onAbort = () => {
      controller?.abort()
      fail(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      controller = await this.watcher.watch(
        `/api/v1/namespaces/${encodeURIComponent(this.namespace)}/pods`,
        {
          fieldSelector: `metadata.name=${name}`,
          timeoutSeconds: WATCH_TIMEOUT_SECONDS,
          ...(resourceVersion ? { resourceVersion } : {}),
        },
        (type: string, object: V1Pod) => {
          if (settled || (type !== 'ADDED' && type !== 'MODIFIED')) return
          if (onUpdate(object)) finish(true)
        },
        (error: unknown) => {
          if (settled) return
          // A watch that times out, is closed by the server, or expired its resourceVersion (410)
          // just ends; the caller re-reads the pod and watches again.
          if (error) logger.debug('Sandbox pod watch ended', { name, error: String(error) })
          finish(false)
        }
      )
      return await outcome
    } finally {
      signal.removeEventListener('abort', onAbort)
      controller?.abort()
    }
  }

  async setExpiresAt(name: string, expiresAtMs: number): Promise<void> {
    await callApi(
      'pod patch',
      () =>
        this.core.patchNamespacedPod(
          {
            name,
            namespace: this.namespace,
            body: { metadata: { annotations: { [EXPIRES_AT_ANNOTATION]: String(expiresAtMs) } } },
          },
          this.mergePatch
        ),
      true
    )
  }

  async deletePod(name: string): Promise<void> {
    try {
      await callApi(
        'pod delete',
        () =>
          this.core.deleteNamespacedPod({
            name,
            namespace: this.namespace,
            gracePeriodSeconds: 0,
          }),
        true
      )
    } catch (error) {
      if (isKubernetesStatus(error, 404)) return
      throw error
    }
  }
}

async function loadPatchOptions() {
  const { PatchStrategy, setHeaderOptions } = await import('@kubernetes/client-node')
  return setHeaderOptions('Content-Type', PatchStrategy.MergePatch)
}

/**
 * Loads cluster credentials the standard way: `KUBECONFIG` (or `~/.kube/config`) when present,
 * otherwise the pod's in-cluster service account.
 */
export async function loadDefaultKubeConfig(): Promise<KubeConfig> {
  const { KubeConfig } = await import('@kubernetes/client-node')
  const config = new KubeConfig()
  config.loadFromDefault()
  return config
}

/** Opens the cluster operations for one namespace. The client is ESM-only and loaded on demand. */
export async function openSandboxCluster(
  config: KubeConfig,
  namespace: string
): Promise<SandboxCluster> {
  const { CoreV1Api, NodeV1Api, Watch } = await import('@kubernetes/client-node')
  return new ClientSandboxCluster(
    namespace,
    config.makeApiClient(CoreV1Api),
    config.makeApiClient(NodeV1Api),
    new Watch(config),
    await loadPatchOptions()
  )
}
