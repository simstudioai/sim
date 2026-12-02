import { createLogger } from '@sim/logger'
import {
  isKubernetesStatus,
  type SandboxCluster,
} from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'
import type { KubernetesSandboxSettings } from '@/lib/execution/remote-sandbox/kubernetes/settings'

const logger = createLogger('KubernetesSandboxIsolation')

/** OCI runtimes that run containers on the node's own kernel. */
const SHARED_KERNEL_HANDLERS = new Set(['', 'runc', 'crun'])

/**
 * How long a refusal is remembered before the RuntimeClass is read again, so a burst of creates
 * against a misconfigured cluster costs one read rather than one each, yet fixing the cluster
 * takes effect without a restart.
 */
const REFUSAL_TTL_MS = 30_000

/**
 * Decides once per provider instance whether sandboxes may run, from the configured RuntimeClass.
 * Untrusted code runs as root in the sandbox, so the pod's runtime must be the isolation boundary:
 * a RuntimeClass that is missing, or whose handler is a shared-kernel runtime, is refused unless
 * the operator set `SANDBOX_K8S_ALLOW_UNISOLATED=true`. A passing verdict is kept for the life of
 * the instance; a refusal is kept for {@link REFUSAL_TTL_MS}.
 */
export class IsolationGuard {
  private verdict: Promise<void> | null = null
  private refusedAtMs = 0

  constructor(private readonly cluster: SandboxCluster) {}

  assertIsolated(settings: KubernetesSandboxSettings): Promise<void> {
    if (
      this.verdict &&
      (this.refusedAtMs === 0 || Date.now() - this.refusedAtMs < REFUSAL_TTL_MS)
    ) {
      return this.verdict
    }
    this.refusedAtMs = 0
    const verdict = this.check(settings)
    this.verdict = verdict
    verdict.catch((error: unknown) => {
      if (this.verdict !== verdict) return
      // A refusal is the cluster's answer; a failed read is not, so the next create asks again.
      if (error instanceof KubernetesSandboxConfigError) this.refusedAtMs = Date.now()
      else this.verdict = null
    })
    return verdict
  }

  private async check(settings: KubernetesSandboxSettings): Promise<void> {
    const { runtimeClassName, allowUnisolated } = settings
    if (allowUnisolated) {
      logger.warn(
        'SANDBOX_K8S_ALLOW_UNISOLATED is set: sandbox pods share the node kernel with untrusted code',
        { runtimeClassName: runtimeClassName ?? null }
      )
      return
    }
    if (!runtimeClassName) {
      throw new KubernetesSandboxConfigError(
        'Kubernetes sandboxes need an isolating RuntimeClass: set SANDBOX_K8S_RUNTIME_CLASS, or set SANDBOX_K8S_ALLOW_UNISOLATED=true to accept a shared kernel.'
      )
    }
    let handler: string | null
    try {
      handler = await this.cluster.readRuntimeClassHandler(runtimeClassName)
    } catch (error) {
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
    if (SHARED_KERNEL_HANDLERS.has(handler.trim().toLowerCase())) {
      throw new KubernetesSandboxConfigError(
        `RuntimeClass "${runtimeClassName}" (SANDBOX_K8S_RUNTIME_CLASS) uses the "${handler}" handler, which shares the node kernel with untrusted code. Use an isolating runtime such as gVisor (runsc) or Kata, or set SANDBOX_K8S_ALLOW_UNISOLATED=true to accept the risk.`
      )
    }
    logger.info('Sandbox pods run under an isolating RuntimeClass', { runtimeClassName, handler })
  }
}
