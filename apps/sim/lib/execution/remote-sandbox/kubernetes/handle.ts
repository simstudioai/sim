import type { createAgentSandboxHandle } from '@/lib/execution/remote-sandbox/agent/handle'
import type { SandboxCluster } from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import type {
  RunCommandOptions,
  SandboxCodeResult,
  SandboxCommandResult,
  SandboxDirectoryEntry,
  SandboxHandle,
} from '@/lib/execution/remote-sandbox/types'

type AgentHandle = ReturnType<typeof createAgentSandboxHandle>

/** The pod a handle runs in, as the control plane last recorded it. */
interface SandboxPodLease {
  name: string
  /** The pod's `sim.ai/expires-at`. */
  expiresAtMs: number
  /** When `activeDeadlineSeconds` ends the pod, whatever the agent's deadline says. */
  hardDeadlineMs: number
}

/**
 * The agent handle for one sandbox pod, with lifetime extension bound to the pod. An extension is
 * capped at the pod's hard deadline (Kubernetes ends the pod there regardless), and recorded in
 * the pod's `sim.ai/expires-at` before the agent is asked for it, so the reaper, which reads only
 * the annotation, never deletes a pod whose agent was told to stay up. Both deadlines are measured
 * on Sim's clock, so a skewed node clock cannot shorten one.
 */
class KubernetesSandboxHandle implements SandboxHandle {
  readonly sandboxId: string
  readonly verifiesCliAtLaunch?: boolean
  readonly extendLifetime?: (lifetimeMs: number) => Promise<void>
  readonly outlives?: (lifetimeMs: number, fromMs: number) => boolean
  private annotatedAtMs: number

  constructor(
    private readonly agent: AgentHandle,
    private readonly lease: SandboxPodLease,
    private readonly cluster: SandboxCluster
  ) {
    this.sandboxId = agent.sandboxId
    this.annotatedAtMs = lease.expiresAtMs
    if (agent.verifiesCliAtLaunch !== undefined)
      this.verifiesCliAtLaunch = agent.verifiesCliAtLaunch
    const { outlives, extendLifetime } = agent
    if (outlives && extendLifetime) {
      this.outlives = (lifetimeMs, fromMs) => outlives.call(agent, lifetimeMs, fromMs)
      this.extendLifetime = (lifetimeMs) => this.extend(lifetimeMs, extendLifetime.bind(agent))
    }
  }

  private async extend(
    lifetimeMs: number,
    extendAgent: (lifetimeMs: number) => Promise<void>
  ): Promise<void> {
    const now = Date.now()
    const grantedMs = Math.min(lifetimeMs, this.lease.hardDeadlineMs - now)
    if (grantedMs <= 0) return
    const expiresAtMs = now + grantedMs
    if (expiresAtMs > this.annotatedAtMs) {
      await this.cluster.setExpiresAt(this.lease.name, expiresAtMs)
      this.annotatedAtMs = expiresAtMs
    }
    await extendAgent(grantedMs)
  }

  runCode(
    code: string,
    options: Parameters<SandboxHandle['runCode']>[1]
  ): Promise<SandboxCodeResult> {
    return this.agent.runCode(code, options)
  }

  runCommand(command: string, options: RunCommandOptions): Promise<SandboxCommandResult> {
    return this.agent.runCommand(command, options)
  }

  getFileSize(path: string): Promise<number> {
    return this.agent.getFileSize(path)
  }

  readFile(path: string): Promise<string> {
    return this.agent.readFile(path)
  }

  readFileStream(
    path: string,
    options: { signal: AbortSignal }
  ): Promise<ReadableStream<Uint8Array>> {
    return this.agent.readFileStream(path, options)
  }

  readFileWithLimit(
    path: string,
    options: { maxBytes: number; encoding: 'utf8' | 'base64'; signal?: AbortSignal }
  ): Promise<{ content: string; byteLength: number }> {
    return this.agent.readFileWithLimit(path, options)
  }

  writeFile(path: string, content: string | ArrayBuffer): Promise<void> {
    return this.agent.writeFile(path, content)
  }

  writeFileStream(
    path: string,
    content: ReadableStream<Uint8Array>,
    options: { signal: AbortSignal }
  ): Promise<void> {
    return this.agent.writeFileStream(path, content, options)
  }

  removeFile(path: string): Promise<void> {
    return this.agent.removeFile(path)
  }

  listFiles(path: string, options?: { depth?: number }): Promise<SandboxDirectoryEntry[]> {
    return this.agent.listFiles(path, options)
  }

  kill(): Promise<void> {
    return this.agent.kill()
  }
}

/** Binds an agent handle to the pod it runs in; see {@link KubernetesSandboxHandle}. */
export function bindSandboxPod(
  agent: AgentHandle,
  lease: SandboxPodLease,
  cluster: SandboxCluster
): SandboxHandle {
  return new KubernetesSandboxHandle(agent, lease, cluster)
}
