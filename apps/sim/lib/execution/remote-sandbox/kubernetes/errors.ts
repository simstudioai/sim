import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { NonRetryableExecutionError } from '@/lib/execution/non-retryable-error'
import { SandboxCapacityError } from '@/lib/execution/remote-sandbox/capacity-error'
import { SELF_HOSTED_SANDBOX_DOCS_URL } from '@/lib/execution/remote-sandbox/docs'

/** Kubernetes sandbox provider docs, named in every configuration error. */
const KUBERNETES_SANDBOX_DOCS_URL = `${SELF_HOSTED_SANDBOX_DOCS_URL}#kubernetes-no-third-party`
/** How sandbox concurrency is sized, named when the namespace's quota is spent. */
const KUBERNETES_SANDBOX_CAPACITY_DOCS_URL = `${SELF_HOSTED_SANDBOX_DOCS_URL}#capacity-and-cost`

/**
 * The deployment is configured in a way no retry can fix: an unset or non-isolating RuntimeClass,
 * an unset image, missing RBAC, or a namespace that rejects the pod. The message names what to
 * change and where it is documented.
 */
export class KubernetesSandboxConfigError extends NonRetryableExecutionError {
  constructor(message: string, options?: ErrorOptions) {
    super(`${message} See ${KUBERNETES_SANDBOX_DOCS_URL}`, options)
    this.name = 'KubernetesSandboxConfigError'
  }
}

/**
 * The cluster has no room for another sandbox right now: the namespace's ResourceQuota is spent,
 * the API server is throttling, or no node could run the pod before the create deadline. Unlike a
 * configuration error, a later attempt may succeed.
 */
export class KubernetesSandboxCapacityError extends SandboxCapacityError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'KubernetesSandboxCapacityError'
  }
}

/** The fields Sim reads from a failed Kubernetes API call. */
export interface KubernetesApiFailure {
  /** HTTP status, or undefined when no response arrived. */
  status?: number
  /** `Status.reason` from the response body, such as `AlreadyExists` or `Forbidden`. */
  reason?: string
  /** `Status.message` from the response body. */
  message: string
  /** `Retry-After` response header, when the API server sent one. */
  retryAfter?: string
}

function parseStatusBody(body: unknown): { reason?: string; message?: string } {
  let parsed: unknown = body
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return { message: body.slice(0, 500) }
    }
  }
  if (!isRecordLike(parsed)) return {}
  return {
    ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
    ...(typeof parsed.message === 'string' ? { message: parsed.message } : {}),
  }
}

/**
 * Reads an `ApiException` from `@kubernetes/client-node` without its default message, which
 * embeds the full response headers and body.
 */
export function describeKubernetesApiFailure(error: unknown): KubernetesApiFailure {
  if (!isRecordLike(error) || typeof error.code !== 'number') {
    return { message: getErrorMessage(error) }
  }
  const status = parseStatusBody(error.body)
  const retryAfter = toRecord(error.headers)['retry-after']
  return {
    status: error.code,
    ...(status.reason ? { reason: status.reason } : {}),
    message: status.message ?? `Kubernetes API request failed (${error.code})`,
    ...(typeof retryAfter === 'string' ? { retryAfter } : {}),
  }
}

/** The API server refused Sim's credentials outright (HTTP 401), on any call. */
export function credentialsRejectedError(options?: ErrorOptions): KubernetesSandboxConfigError {
  return new KubernetesSandboxConfigError(
    "The Kubernetes API server rejected Sim's credentials (401). Fix the KUBECONFIG Sim runs with, or the service-account token mounted into its pod.",
    options
  )
}

/**
 * A ValidatingAdmissionPolicy refusal. The API server phrases it as
 * `ValidatingAdmissionPolicy '<policy>' with binding '<binding>' denied request: <message>`
 * (kubernetes `staging/src/k8s.io/apiserver/pkg/admission/plugin/policy/validating/dispatcher.go`),
 * under a 422 Invalid by default or a 403 when the policy sets `reason: Forbidden`.
 */
const ADMISSION_POLICY_DENIAL = /ValidatingAdmissionPolicy '([^']*)'.*denied request/

/** Throttled or server-side failures; an unanswered request (no status) is retryable too. */
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])

/** True for a failed API call that a short, bounded retry may get past. */
export function isRetryableKubernetesFailure(failure: KubernetesApiFailure): boolean {
  return failure.status === undefined || RETRYABLE_STATUSES.has(failure.status)
}

/**
 * Turns a failed pod create into the error the caller and the operator act on. Quota exhaustion
 * and throttling are capacity, an admission or RBAC refusal is configuration, and anything else
 * keeps the API server's own message.
 */
export function toPodCreateError(failure: KubernetesApiFailure, namespace: string): Error {
  if (failure.status === 403 && /exceeded quota/i.test(failure.message)) {
    return new KubernetesSandboxCapacityError(
      `Sandbox limit reached: the Kubernetes sandbox namespace "${namespace}" has used its ResourceQuota, so no new sandbox can start until running ones finish. Raise sandbox.kubernetes.quota (pods, cpu, memory, ephemeralStorage) in the Helm values, or the namespace's ResourceQuota directly, or run fewer sandboxes at once. See ${KUBERNETES_SANDBOX_CAPACITY_DOCS_URL}. Cluster detail: ${failure.message}`
    )
  }
  if (failure.status === 429) {
    return new KubernetesSandboxCapacityError(
      'The Kubernetes API server is throttling sandbox creation; retry shortly.'
    )
  }
  const policy = ADMISSION_POLICY_DENIAL.exec(failure.message)?.[1]
  if (policy !== undefined && (failure.status === 403 || failure.status === 422)) {
    return new KubernetesSandboxConfigError(
      `The ValidatingAdmissionPolicy "${policy}" refused the sandbox pod. When that is the chart's sandbox admission policy (sandbox.kubernetes.admissionPolicy), the policy and the app that builds the pod are from different releases: upgrade the Helm chart and the app image together. Cluster detail: ${failure.message}`
    )
  }
  if (failure.status === 403 && /violates PodSecurity/i.test(failure.message)) {
    return new KubernetesSandboxConfigError(
      `The namespace "${namespace}" (SANDBOX_K8S_NAMESPACE) rejects sandbox pods under its Pod Security level. Sandbox pods run their agent as root inside the isolated runtime, so label the namespace pod-security.kubernetes.io/enforce=baseline. Cluster detail: ${failure.message}`
    )
  }
  if (failure.status === 403) {
    return new KubernetesSandboxConfigError(
      `Sim's service account may not create pods in namespace "${namespace}" (SANDBOX_K8S_NAMESPACE). Grant it the sandbox Role. Cluster detail: ${failure.message}`
    )
  }
  if (failure.status === 404) {
    return new KubernetesSandboxConfigError(
      `The sandbox namespace "${namespace}" does not exist. Create it or set SANDBOX_K8S_NAMESPACE.`
    )
  }
  if (failure.status === 400 || failure.status === 422) {
    return new KubernetesSandboxConfigError(
      `The cluster rejected the sandbox pod spec; check SANDBOX_K8S_NODE_SELECTOR, SANDBOX_K8S_TOLERATIONS, and the SANDBOX_K8S_* resource settings. Cluster detail: ${failure.message}`
    )
  }
  return new Error(`Kubernetes sandbox create failed: ${failure.message}`)
}
