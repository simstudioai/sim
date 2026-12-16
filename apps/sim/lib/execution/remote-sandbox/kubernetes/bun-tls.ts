import type {
  HttpLibrary,
  KubeConfig,
  Observable,
  RequestContext,
  ResponseContext,
  Watch,
} from '@kubernetes/client-node'
import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'

type KubernetesClient = typeof import('@kubernetes/client-node')

/** The part of client-node's `Watch` the cluster client calls. */
export type PodWatcher = Pick<Watch, 'watch'>

/**
 * A transport for `@kubernetes/client-node` under Bun, whose fetch ignores the undici
 * `dispatcher` client-node passes the cluster CA, client certificate, and proxy through: without
 * this, every call to a cluster whose CA is not in the system store fails TLS verification. The
 * HTTP library replaces the generated client's per call (`ConfigurationOptions.httpApi`); the
 * watcher replaces `Watch`, which calls undici's fetch directly with no extension point.
 */
export interface BunKubernetesTransport {
  httpApi: HttpLibrary
  watcher: PodWatcher
}

/**
 * Bun's additions to fetch's `RequestInit`: TLS material and the proxy. `false` connects directly
 * whatever `HTTP(S)_PROXY` says; `respectNoProxy: false` keeps an explicit proxy from being
 * skipped for a host `NO_PROXY` names.
 */
interface BunFetchInit extends RequestInit {
  tls?: {
    ca?: Buffer
    cert?: Buffer
    key?: Buffer
    rejectUnauthorized?: boolean
    serverName?: string
  }
  proxy?: false | { url: string; respectNoProxy: boolean }
}

/** No bytes on a watch for this long ends it, as client-node's own `Watch` does. */
const WATCH_INACTIVITY_MS = 30_000

/** True when this process runs under Bun rather than Node. */
export function isBunRuntime(): boolean {
  return typeof process.versions.bun === 'string'
}

/**
 * Fetches with the kubeconfig's TLS settings for its current cluster and user, read on every
 * request as client-node reads them (an in-cluster CA file can be rotated in place). Request
 * authentication (bearer token, exec plugin) is applied by the caller, through client-node.
 *
 * The route is client-node's under Node: through the cluster's `proxy-url` when it has one (which
 * client-node's undici `ProxyAgent` uses for every request, `NO_PROXY` or not), otherwise direct.
 * client-node's dispatchers never read an operator's `HTTP(S)_PROXY`, but Bun's fetch would, so
 * it is told not to.
 */
function kubeFetch(
  config: KubeConfig,
  client: KubernetesClient,
  url: string | URL,
  init: RequestInit
): Promise<Response> {
  const cluster = config.getCurrentCluster()
  const user = config.getCurrentUser()
  const tls: NonNullable<BunFetchInit['tls']> = {}
  const ca = cluster ? client.bufferFromFileOrString(cluster.caFile, cluster.caData) : null
  if (ca) tls.ca = ca
  if (user) {
    const cert = client.bufferFromFileOrString(user.certFile, user.certData)
    const key = client.bufferFromFileOrString(user.keyFile, user.keyData)
    if (cert) tls.cert = cert
    if (key) tls.key = key
  }
  if (cluster?.skipTLSVerify) tls.rejectUnauthorized = false
  if (cluster?.tlsServerName) tls.serverName = cluster.tlsServerName
  const request: BunFetchInit = {
    ...init,
    tls,
    proxy: cluster?.proxyUrl ? { url: cluster.proxyUrl, respectNoProxy: false } : false,
  }
  return fetch(url, request)
}

/** Fails fast on what Bun's fetch cannot carry, instead of silently connecting directly. */
function assertSupportedProxy(config: KubeConfig): void {
  const proxyUrl = config.getCurrentCluster()?.proxyUrl
  if (proxyUrl && !/^https?:\/\//i.test(proxyUrl)) {
    // Only the scheme is named: the URL may carry proxy credentials.
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(proxyUrl)?.[1]
    throw new KubernetesSandboxConfigError(
      `The kubeconfig's cluster proxy-url ${scheme ? `uses the "${scheme}" scheme` : 'has no scheme'}, but Sim supports only http:// and https:// proxies when it runs under Bun (its app image). Use an HTTP(S) proxy or none.`
    )
  }
}

class BunHttpLibrary implements HttpLibrary {
  constructor(
    private readonly config: KubeConfig,
    private readonly client: KubernetesClient
  ) {}

  send(request: RequestContext): Observable<ResponseContext> {
    const { ResponseContext: ResponseContextClass, Observable: ObservableClass } = this.client
    const body = request.getBody()
    // The sandbox provider sends JSON and merge patches only; a multipart body would be new.
    if (body !== undefined && typeof body !== 'string' && !(body instanceof URLSearchParams)) {
      throw new Error('The Kubernetes client under Bun sends string or URL-encoded bodies only')
    }
    const response = kubeFetch(this.config, this.client, request.getUrl(), {
      method: request.getHttpMethod(),
      body,
      headers: request.getHeaders(),
      signal: request.getSignal(),
    }).then((reply) => {
      const headers: Record<string, string> = {}
      reply.headers.forEach((value, name) => {
        headers[name] = value
      })
      return new ResponseContextClass(reply.status, headers, {
        text: () => reply.text(),
        binary: async () => Buffer.from(await reply.arrayBuffer()),
        stream: () => reply.body,
      })
    })
    return new ObservableClass(response)
  }
}

/** client-node's `Watch.watch`, over {@link kubeFetch}: same arguments, callbacks, and result. */
class BunWatch implements PodWatcher {
  constructor(
    private readonly config: KubeConfig,
    private readonly client: KubernetesClient
  ) {}

  async watch(
    path: string,
    queryParams: Record<string, string | number | boolean | undefined>,
    callback: (phase: string, apiObj: unknown, watchObj?: unknown) => void,
    done: (err: unknown) => void
  ): Promise<AbortController> {
    const cluster = this.config.getCurrentCluster()
    if (!cluster) throw new Error('No currently active cluster')
    const url = new URL(cluster.server + path)
    url.searchParams.set('watch', 'true')
    for (const [key, value] of Object.entries(queryParams)) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const resetTimer = () => {
      clearTimeout(timer)
      timer = setTimeout(
        () => controller.abort(new DOMException('The watch went idle', 'TimeoutError')),
        WATCH_INACTIVITY_MS
      )
      timer.unref?.()
    }
    let doneCalled = false
    const finish = (error: unknown) => {
      if (doneCalled) return
      doneCalled = true
      clearTimeout(timer)
      controller.abort()
      done(error)
    }
    const context = new this.client.RequestContext(url.toString(), this.client.HttpMethod.GET)
    await this.config.applySecurityAuthentication(context)
    try {
      resetTimer()
      const response = await kubeFetch(this.config, this.client, url, {
        method: 'GET',
        headers: context.getHeaders(),
        signal: controller.signal,
      })
      if (response.status !== 200 || !response.body) {
        const error = Object.assign(new Error(response.statusText || 'Watch failed'), {
          statusCode: response.status,
        })
        throw error
      }
      resetTimer()
      void this.readLines(response.body, resetTimer, callback).then(
        () => finish(null),
        (error: unknown) => finish(error)
      )
    } catch (error) {
      finish(error)
    }
    return controller
  }

  /** Hands each complete JSON line to `callback`, skipping lines that do not parse. */
  private async readLines(
    body: ReadableStream<Uint8Array>,
    onData: () => void,
    callback: (phase: string, apiObj: unknown, watchObj?: unknown) => void
  ): Promise<void> {
    const decoder = new TextDecoder()
    let buffered = ''
    for await (const chunk of body) {
      onData()
      buffered += decoder.decode(chunk, { stream: true })
      let newline = buffered.indexOf('\n')
      while (newline !== -1) {
        const line = buffered.slice(0, newline)
        buffered = buffered.slice(newline + 1)
        newline = buffered.indexOf('\n')
        let event: { type: string; object: unknown }
        try {
          event = JSON.parse(line)
        } catch {
          continue
        }
        callback(event.type, event.object, event)
      }
    }
  }
}

/** The Bun transport for `config`. Throws when the kubeconfig names a proxy Bun cannot use. */
export function createBunKubernetesTransport(
  config: KubeConfig,
  client: KubernetesClient
): BunKubernetesTransport {
  assertSupportedProxy(config)
  return { httpApi: new BunHttpLibrary(config, client), watcher: new BunWatch(config, client) }
}
