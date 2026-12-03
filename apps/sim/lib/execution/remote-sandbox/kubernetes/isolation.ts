import { createLogger } from '@sim/logger'
import {
  isKubernetesStatus,
  type SandboxCluster,
} from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import {
  credentialsRejectedError,
  KubernetesSandboxConfigError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import type { KubernetesSandboxSettings } from '@/lib/execution/remote-sandbox/kubernetes/settings'

const logger = createLogger('KubernetesSandboxIsolation')

/**
 * RuntimeClass handlers known to give each pod its own kernel:
 *
 * - gVisor: `runsc` and `runsc-*` variants, or `gvisor` as some managed clusters name it.
 * - Kata Containers: `kata` and its per-hypervisor `kata-*` handlers (`kata-qemu`, `kata-fc`, ...).
 * - Firecracker-based runtimes registered as `firecracker`.
 * - AWS Nitro Sandboxes on EKS: the `isolated-sandbox` and `confidential-sandbox` classes
 *   (https://docs.aws.amazon.com/eks/latest/userguide/sandboxing-isolated-setup.html), whose
 *   handler carries the class name in AWS's published RuntimeClass.
 *
 * Anything else, `runc` and `crun` included, is treated as sharing the node kernel. An operator
 * with another isolating runtime names its handler in `SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS`.
 */
const ISOLATING_HANDLER =
  /^(?:runsc(?:-.+)?|gvisor|kata(?:-.+)?|firecracker|isolated-sandbox|confidential-sandbox)$/

/**
 * How long a refusal is remembered before the RuntimeClass is read again, so a burst of creates
 * against a misconfigured cluster costs one read rather than one each, yet fixing the cluster
 * takes effect without a restart.
 */
const REFUSAL_TTL_MS = 30_000

/** True when `handler` runs pods on a kernel of their own. */
function isIsolatingHandler(handler: string, trustedRuntimeHandlers: readonly string[]): boolean {
  const normalized = handler.trim().toLowerCase()
  return (
    ISOLATING_HANDLER.test(normalized) ||
    trustedRuntimeHandlers.some((trusted) => trusted.toLowerCase() === normalized)
  )
}

/**
 * Decides once per provider instance whether sandboxes may run, from the configured RuntimeClass.
 * Untrusted code runs as root in the sandbox, so the pod's runtime must be the isolation boundary:
 * a RuntimeClass that is missing, or whose handler is not a known isolating runtime, is refused
 * unless the operator set `SANDBOX_K8S_ALLOW_UNISOLATED=true`. A passing verdict is kept for the
 * life of the instance; a refusal is kept for {@link REFUSAL_TTL_MS}.
 */
export class IsolationGuard {
  private verdict: Promise<void> | null = null
  private refusedAtMs = 0

  constructor(
    private readonly cluster: SandboxCluster,
    private readonly settings: KubernetesSandboxSettings
  ) {}

  /**
   * Resolves once the RuntimeClass is verified. Concurrent callers share one read, which runs
   * under the cluster client's own request bounds rather than any caller's deadline, so a caller
   * whose `signal` aborts stops waiting without failing the others.
   */
  assertIsolated(signal?: AbortSignal): Promise<void> {
    const verdict = this.currentVerdict()
    if (!signal) return verdict
    if (signal.aborted) return Promise.reject(signal.reason)
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      verdict.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
    })
  }

  private currentVerdict(): Promise<void> {
    if (
      this.verdict &&
      (this.refusedAtMs === 0 || Date.now() - this.refusedAtMs < REFUSAL_TTL_MS)
    ) {
      return this.verdict
    }
    this.refusedAtMs = 0
    const verdict = this.check()
    this.verdict = verdict
    verdict.catch((error: unknown) => {
      if (this.verdict !== verdict) return
      // A refusal is the cluster's answer; a failed read is not, so the next create asks again.
      if (error instanceof KubernetesSandboxConfigError) this.refusedAtMs = Date.now()
      else this.verdict = null
    })
    return verdict
  }

  private async check(): Promise<void> {
    const { settings } = this
    if (settings.allowUnisolated) {
      logger.warn(
        'SANDBOX_K8S_ALLOW_UNISOLATED is set: sandbox pods share the node kernel with untrusted code',
        { runtimeClassName: settings.runtimeClassName ?? null }
      )
      return
    }
    const { runtimeClassName } = settings
    let handler: string | null
    try {
      handler = await this.cluster.readRuntimeClassHandler(runtimeClassName)
    } catch (error) {
      if (isKubernetesStatus(error, 401)) throw credentialsRejectedError({ cause: error })
      if (isKubernetesStatus(error, 403)) {
        throw new KubernetesSandboxConfigError(
          `Sim's service account may not read RuntimeClass "${runtimeClassName}". Grant it get on runtimeclasses (a ClusterRole), so the isolation of SANDBOX_K8S_RUNTIME_CLASS can be verified.`,
          { cause: error }
        )
      }
      throw error
    }
    if (handler === null) {
      throw new KubernetesSandboxConfigError(
        `RuntimeClass "${runtimeClassName}" (SANDBOX_K8S_RUNTIME_CLASS) does not exist in the cluster. Install the sandbox runtime (gVisor, Kata, or a microVM runtime) and its RuntimeClass, or point SANDBOX_K8S_RUNTIME_CLASS at an existing one.`
      )
    }
    if (!isIsolatingHandler(handler, settings.trustedRuntimeHandlers)) {
      throw new KubernetesSandboxConfigError(
        `RuntimeClass "${runtimeClassName}" (SANDBOX_K8S_RUNTIME_CLASS) uses the "${handler}" handler, which Sim does not recognise as isolating untrusted code from the node kernel. Use gVisor (runsc), Kata, or a microVM runtime; name a custom isolating handler in SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS; or set SANDBOX_K8S_ALLOW_UNISOLATED=true to accept a shared kernel.`
      )
    }
    logger.info('Sandbox pods run under an isolating RuntimeClass', { runtimeClassName, handler })
  }
}
