import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type {
  ConfigurationOptions,
  CoreV1Api,
  CoreV1Event,
  HttpLibrary,
  KubeConfig,
  NodeV1Api,
  Observable,
  ObservableMiddleware,
  V1Pod,
} from '@kubernetes/client-node'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import {
  createBunKubernetesTransport,
  isBunRuntime,
  type PodWatcher,
} from '@/lib/execution/remote-sandbox/kubernetes/bun-tls'
import {
  credentialsRejectedError,
  describeKubernetesApiFailure,
  isRetryableKubernetesFailure,
  type KubernetesApiFailure,
  KubernetesSandboxConfigError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import {
  EXPIRES_AT_ANNOTATION,
  podExpiresAtMs,
  RETIRED_ANNOTATION,
} from '@/lib/execution/remote-sandbox/kubernetes/pod'

const logger = createLogger('KubernetesSandboxCluster')

const MAX_ATTEMPTS = 3
const RETRY_BACKOFF = { baseMs: 250, maxMs: 4_000 }
/** Bound on one non-watch API request; a healthy API server answers well within it. */
const REQUEST_TIMEOUT_MS = 10_000
/** One page of a pod listing; sessions and the reaper page through larger sets. */
const LIST_PAGE_SIZE = 500
/** Server-side bound on one watch request; the waiter re-reads and re-watches after it. */
const WATCH_TIMEOUT_SECONDS = 30
const MERGE_PATCH = 'application/merge-patch+json'
/** Where Kubernetes mounts a pod's service-account token; its presence means in-cluster. */
const SERVICE_ACCOUNT_TOKEN_PATH = '/var/run/secrets/kubernetes.io/serviceaccount/token'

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
 * How a pod watch ended:
 * - `matched`: the caller's predicate accepted an update.
 * - `deleted`: the pod was deleted.
 * - `ended`: the stream closed, failed, or reported an error (a 410 Gone for a resourceVersion too
 *   old included); the caller backs off, re-reads the pod, and watches again from there.
 */
type PodWatchEnd = 'matched' | 'deleted' | 'ended'

/** Per-call options: aborts with the caller's deadline as well as the per-request timeout. */
interface CallOptions {
  signal?: AbortSignal
}

/**
 * The cluster operations the sandbox provider performs, scoped to one namespace. Every method
 * maps to one API verb the sandbox Role grants: pods create/get/list/watch/delete/patch, events
 * list, and runtimeclasses get. Every request other than a watch is bounded by
 * {@link REQUEST_TIMEOUT_MS} and by the caller's signal. A 401 on any of them (a watch included)
 * fails as {@link credentialsRejectedError}: no retry or fallback gets past refused credentials.
 */
export interface SandboxCluster {
  readonly namespace: string
  /** The RuntimeClass's handler, or null when no such RuntimeClass exists. */
  readRuntimeClassHandler(name: string, options?: CallOptions): Promise<string | null>
  /** Creates the pod once, without retrying; the caller decides what a failure means. */
  createPod(pod: V1Pod, options?: CallOptions): Promise<V1Pod>
  /** Null when the pod does not exist. */
  readPod(name: string, options?: CallOptions): Promise<V1Pod | null>
  /** Every pod matching the label selector, across pages. */
  listPods(labelSelector: string, options?: CallOptions): Promise<V1Pod[]>
  /** The pod's events, or null when the service account may not list events. */
  listPodEvents(name: string, options?: CallOptions): Promise<CoreV1Event[] | null>
  /**
   * Streams the pod's updates from `resourceVersion` until `onUpdate` returns true or the watch
   * ends. Rejects when `signal` aborts, even while connecting.
   */
  watchPod(
    name: string,
    resourceVersion: string | undefined,
    onUpdate: (pod: V1Pod) => boolean,
    signal: AbortSignal
  ): Promise<PodWatchEnd>
  /**
   * Marks the pod retired (`sim.ai/retired`), so session lookups never pick it again. Its
   * `sim.ai/expires-at` is left alone: commands already running on it keep their deadline, and
   * the reaper deletes it only once that passes.
   */
  retirePod(name: string, options?: CallOptions): Promise<void>
  /**
   * Raises the pod's `sim.ai/expires-at` to `expiresAtMs` and never lowers it, so a handle holding
   * an older deadline cannot undo a later one that another handle on the same pod recorded.
   */
  extendExpiresAt(name: string, expiresAtMs: number, options?: CallOptions): Promise<void>
  /**
   * Deletes the pod with its own termination grace period. Resolves once the API server accepts
   * the delete (or the pod was never there); its containers may still be stopping, so a caller
   * that must know the process ended re-reads the pod until it is gone.
   */
  deletePod(name: string, options?: CallOptions): Promise<void>
}

type ObservableConstructor = new <T>(promise: Promise<T>) => Observable<T>

/** HTTP status the watch carried on a failed connect, from client-node's `statusCode`. */
function watchStatus(error: unknown): number | undefined {
  return isRecordLike(error) && typeof error.statusCode === 'number' ? error.statusCode : undefined
}

class ClientSandboxCluster implements SandboxCluster {
  constructor(
    readonly namespace: string,
    private readonly core: CoreV1Api,
    private readonly node: NodeV1Api,
    private readonly watcher: PodWatcher,
    private readonly ObservableClass: ObservableConstructor,
    /** Replaces client-node's own HTTP library on every call; set only under Bun. */
    private readonly httpApi?: HttpLibrary
  ) {}

  /**
   * Request options carrying an abort signal (and optionally a Content-Type) into client-node's
   * fetch: a request middleware sets them on the `RequestContext`, which client-node passes to
   * `fetch` as its `signal`. Appended, so the client's own middleware (its User-Agent) still runs.
   * Under Bun they also carry the HTTP library that hands the kubeconfig's TLS settings to fetch.
   */
  private requestOptions(signal: AbortSignal, contentType?: string): ConfigurationOptions {
    const ObservableClass = this.ObservableClass
    const middleware: ObservableMiddleware = {
      pre: (context) => {
        context.setSignal(signal)
        if (contentType) context.setHeaderParam('Content-Type', contentType)
        return new ObservableClass(Promise.resolve(context))
      },
      post: (response) => new ObservableClass(Promise.resolve(response)),
    }
    return {
      middleware: [middleware],
      middlewareMergeStrategy: 'append',
      ...(this.httpApi ? { httpApi: this.httpApi } : {}),
    }
  }

  /**
   * Runs one API call under a fresh per-request timeout, retrying a throttled, unavailable, or
   * unanswered request a bounded number of times when `retry` is set. Only idempotent operations
   * retry here; a create handles its own.
   */
  private async call<T>(
    operation: string,
    request: (options: ConfigurationOptions) => Promise<T>,
    settings: { retry: boolean; signal?: AbortSignal; contentType?: string }
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      settings.signal?.throwIfAborted()
      const signal = AbortSignal.any([
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(settings.signal ? [settings.signal] : []),
      ])
      try {
        return await request(this.requestOptions(signal, settings.contentType))
      } catch (error) {
        settings.signal?.throwIfAborted()
        const failure = describeKubernetesApiFailure(error)
        if (failure.status === 401) {
          throw credentialsRejectedError({
            cause: new KubernetesApiError(operation, failure, { cause: error }),
          })
        }
        if (!settings.retry || attempt >= MAX_ATTEMPTS || !isRetryableKubernetesFailure(failure)) {
          throw new KubernetesApiError(operation, failure, { cause: error })
        }
        logger.warn('Kubernetes API request failed; retrying', {
          operation,
          attempt,
          status: failure.status,
        })
        await interruptibleSleep(
          backoffWithJitter(attempt, parseRetryAfter(failure.retryAfter ?? null), RETRY_BACKOFF),
          settings.signal
        )
      }
    }
  }

  async readRuntimeClassHandler(name: string, options: CallOptions = {}): Promise<string | null> {
    try {
      const runtimeClass = await this.call(
        'RuntimeClass read',
        (request) => this.node.readRuntimeClass({ name }, request),
        { retry: true, ...options }
      )
      return runtimeClass.handler
    } catch (error) {
      if (isKubernetesStatus(error, 404)) return null
      throw error
    }
  }

  createPod(pod: V1Pod, options: CallOptions = {}): Promise<V1Pod> {
    return this.call(
      'pod create',
      (request) => this.core.createNamespacedPod({ namespace: this.namespace, body: pod }, request),
      { retry: false, ...options }
    )
  }

  async readPod(name: string, options: CallOptions = {}): Promise<V1Pod | null> {
    try {
      return await this.call(
        'pod read',
        (request) => this.core.readNamespacedPod({ name, namespace: this.namespace }, request),
        { retry: true, ...options }
      )
    } catch (error) {
      if (isKubernetesStatus(error, 404)) return null
      throw error
    }
  }

  async listPods(labelSelector: string, options: CallOptions = {}): Promise<V1Pod[]> {
    const pods: V1Pod[] = []
    let continueToken: string | undefined
    do {
      const page = await this.call(
        'pod list',
        (request) =>
          this.core.listNamespacedPod(
            {
              namespace: this.namespace,
              labelSelector,
              limit: LIST_PAGE_SIZE,
              ...(continueToken ? { _continue: continueToken } : {}),
            },
            request
          ),
        { retry: true, ...options }
      )
      pods.push(...page.items)
      continueToken = page.metadata?._continue || undefined
    } while (continueToken)
    return pods
  }

  async listPodEvents(name: string, options: CallOptions = {}): Promise<CoreV1Event[] | null> {
    try {
      const events = await this.call(
        'event list',
        (request) =>
          this.core.listNamespacedEvent(
            { namespace: this.namespace, fieldSelector: `involvedObject.name=${name}` },
            request
          ),
        { retry: true, ...options }
      )
      return events.items
    } catch (error) {
      if (isKubernetesStatus(error, 403)) return null
      throw error
    }
  }

  async watchPod(
    name: string,
    resourceVersion: string | undefined,
    onUpdate: (pod: V1Pod) => boolean,
    signal: AbortSignal
  ): Promise<PodWatchEnd> {
    signal.throwIfAborted()
    let settled = false
    let finish: (end: PodWatchEnd) => void = () => {}
    let fail: (error: unknown) => void = () => {}
    const outcome = new Promise<PodWatchEnd>((resolve, reject) => {
      finish = (end) => {
        if (settled) return
        settled = true
        resolve(end)
      }
      fail = (error) => {
        if (settled) return
        settled = true
        reject(error)
      }
    })
    const onAbort = () => fail(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    // Not awaited: client-node resolves it only once the response headers arrive, and the
    // deadline must be able to end a connect that hangs.
    const connecting = this.watcher.watch(
      `/api/v1/namespaces/${encodeURIComponent(this.namespace)}/pods`,
      {
        fieldSelector: `metadata.name=${name}`,
        timeoutSeconds: WATCH_TIMEOUT_SECONDS,
        allowWatchBookmarks: false,
        ...(resourceVersion ? { resourceVersion } : {}),
      },
      (type: string, object: unknown) => {
        if (type === 'DELETED') return finish('deleted')
        if (type === 'ERROR') return finish('ended')
        if ((type === 'ADDED' || type === 'MODIFIED') && onUpdate(object as V1Pod)) {
          finish('matched')
        }
      },
      (error: unknown) => {
        if (!error) return finish('ended')
        const status = watchStatus(error)
        if (status === 401) return fail(credentialsRejectedError({ cause: error }))
        if (status === 403) {
          return fail(
            new KubernetesSandboxConfigError(
              `Sim's service account may not watch pods in namespace "${this.namespace}" (SANDBOX_K8S_NAMESPACE). Grant it the watch verb on pods in the sandbox Role.`
            )
          )
        }
        logger.debug('Sandbox pod watch ended', { name, status, error: getErrorMessage(error) })
        finish('ended')
      }
    )
    connecting.catch(fail)
    try {
      return await outcome
    } finally {
      signal.removeEventListener('abort', onAbort)
      void connecting.then(
        (controller) => controller.abort(),
        () => {}
      )
    }
  }

  async retirePod(name: string, options: CallOptions = {}): Promise<void> {
    await this.call(
      'pod patch',
      (request) =>
        this.core.patchNamespacedPod(
          {
            name,
            namespace: this.namespace,
            body: { metadata: { annotations: { [RETIRED_ANNOTATION]: 'true' } } },
          },
          request
        ),
      { retry: true, contentType: MERGE_PATCH, ...options }
    )
  }

  async extendExpiresAt(
    name: string,
    expiresAtMs: number,
    options: CallOptions = {}
  ): Promise<void> {
    await this.compareAndSetExpiresAt(
      name,
      expiresAtMs,
      (pod) => {
        const recordedAtMs = pod ? podExpiresAtMs(pod) : null
        return recordedAtMs === null || recordedAtMs < expiresAtMs
      },
      options
    )
  }

  /**
   * Reads the pod and patches its deadline to `expiresAtMs` only when `shouldWrite` accepts what
   * it read, preconditioned on the read's resourceVersion: a write that landed in between makes
   * the API server answer 409, and the pod is read and judged again. Patching a pod that no longer
   * exists fails with 404.
   */
  private async compareAndSetExpiresAt(
    name: string,
    expiresAtMs: number,
    shouldWrite: (pod: V1Pod | null) => boolean,
    options: CallOptions
  ): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const pod = await this.readPod(name, options)
      if (!shouldWrite(pod)) return
      try {
        await this.call(
          'pod patch',
          (request) =>
            this.core.patchNamespacedPod(
              {
                name,
                namespace: this.namespace,
                body: {
                  metadata: {
                    resourceVersion: pod?.metadata?.resourceVersion,
                    annotations: { [EXPIRES_AT_ANNOTATION]: String(expiresAtMs) },
                  },
                },
              },
              request
            ),
          { retry: true, contentType: MERGE_PATCH, ...options }
        )
        return
      } catch (error) {
        if (!isKubernetesStatus(error, 409) || attempt >= MAX_ATTEMPTS) throw error
      }
    }
  }

  async deletePod(name: string, options: CallOptions = {}): Promise<void> {
    try {
      await this.call(
        'pod delete',
        (request) => this.core.deleteNamespacedPod({ name, namespace: this.namespace }, request),
        { retry: true, ...options }
      )
    } catch (error) {
      if (isKubernetesStatus(error, 404)) return
      throw error
    }
  }
}

/**
 * Whether Sim runs in the cluster it creates sandboxes in: it has a service-account token and no
 * kubeconfig, which {@link loadDefaultKubeConfig} prefers and which could name another cluster.
 */
export function usesInClusterCredentials(): boolean {
  return (
    !process.env.KUBECONFIG?.trim() &&
    !existsSync(homeKubeConfigPath()) &&
    existsSync(SERVICE_ACCOUNT_TOKEN_PATH)
  )
}

function homeKubeConfigPath(): string {
  return path.join(process.env.HOME || homedir(), '.kube', 'config')
}

/**
 * Loads cluster credentials: the file `KUBECONFIG` names (or `~/.kube/config`) when out of the
 * cluster, otherwise the pod's in-cluster service account. Throws when there is neither, instead
 * of client-node's silent fallback to an unauthenticated `http://localhost:8080`.
 */
export async function loadDefaultKubeConfig(): Promise<KubeConfig> {
  const kubeconfigFile = process.env.KUBECONFIG?.trim()
  if (
    !kubeconfigFile &&
    !existsSync(homeKubeConfigPath()) &&
    !existsSync(SERVICE_ACCOUNT_TOKEN_PATH)
  ) {
    throw new KubernetesSandboxConfigError(
      'Sim found no Kubernetes credentials: no KUBECONFIG, no ~/.kube/config, and no in-cluster service-account token. Run Sim in the cluster with a service account bound to the sandbox Role (and its token mounted), or set KUBECONFIG.'
    )
  }
  const { KubeConfig } = await import('@kubernetes/client-node')
  const config = new KubeConfig()
  config.loadFromDefault()
  return config
}

/**
 * Opens the cluster operations for one namespace. The client is ESM-only and loaded on demand.
 * Under Bun (Sim's app image) requests go through the Bun transport, since Bun's fetch would drop
 * the cluster CA and client certificate client-node hands it; under Node, client-node's own.
 */
export async function openSandboxCluster(
  config: KubeConfig,
  namespace: string
): Promise<SandboxCluster> {
  const client = await import('@kubernetes/client-node')
  const bunTransport = isBunRuntime() ? createBunKubernetesTransport(config, client) : null
  return new ClientSandboxCluster(
    namespace,
    config.makeApiClient(client.CoreV1Api),
    config.makeApiClient(client.NodeV1Api),
    bunTransport?.watcher ?? new client.Watch(config),
    client.Observable,
    bunTransport?.httpApi
  )
}
