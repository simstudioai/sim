import type { Principal } from '@sim/auth/principal'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import type { CopilotChatDelegationContext } from '@/lib/mothership/auth/application-delegation'
import type { AgentCliRawResult } from '@/lib/mothership/generated/agent-cli'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/**
 * Sim's half of the mothership↔CLI translation layer: generic execution PRIMITIVES.
 * The worker owns the grammar (what commands exist, how argv parses, pipes, help, the
 * card); this side only executes typed requests. Nothing here parses argv tokens,
 * matches command names, or interprets flags — that is enforced by
 * scripts/check-agent-cli-boundary.ts.
 *
 * Engines reuse the v2 surface through the CLI's own typed client — same identity,
 * same authorization — and transform typed responses. They never re-parse rendered CLI
 * output, and they never grow a new data-access path: anything v2 cannot answer gets an
 * internal application call added here, not a v2 change.
 */

/** The one client capability engines use; SimClient satisfies it structurally. */
interface AgentCliClient {
  request<T>(path: string, options?: { query?: Record<string, string> }): Promise<T>
}

export interface AgentCliRuntime {
  client: AgentCliClient
  workspaceId: string
  chatOrganizationId?: string
  chatPrincipal?: Principal
  /**
   * The caller as the v2 surface resolved it from the embedded credential. Present, an
   * engine may read a platform catalog through its application use case in one call
   * instead of paging it through the client; absent, the client is the only path.
   */
  principal?: Principal
  /** Validated immutable target; used to select each direct engine operation's declared audience. */
  invocation?: CopilotChatDelegationContext

  /** The human the command acts as — reference resolution and grants scope to them. */
  userId: string
  chatId?: string
  /**
   * The invocation's secret provenance, which model egress redacts the result with. Egress
   * matches whole secrets, so an engine that clips or splits text it read redacts it here first.
   */
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
  /** The admitted payer of the tool call, charged when an engine spends on a hosted key. */
  billingAttribution?: BillingAttributionSnapshot
  signal?: AbortSignal
}

export type AgentCliResult = AgentCliRawResult

/** Command-local flags exactly as the worker parsed them: strings, or true for bare flags. */
export type AgentCliFlags = Readonly<Record<string, string | true>>

/** One augmentation's execution, keyed in engines/index.ts by the worker's canonical name. */
export interface AgentCliEngine {
  /** Singular-resource engines may open their authorized reads; collection discovery never does. */
  openReadResources?: boolean
  /**
   * Present when the engine reads nothing of a workspace, so an organization chat may run
   * it without naming one.
   */
  withoutWorkspace?(
    positionals: string[],
    flags: AgentCliFlags,
    caller: { userId: string }
  ): Promise<AgentCliResult>
  execute(
    positionals: string[],
    runtime: AgentCliRuntime,
    flags: AgentCliFlags
  ): Promise<AgentCliResult>
}

export function agentCliOk(stdout: string): AgentCliResult {
  return { exitCode: 0, stdout, stderr: '' }
}

export function agentCliFail(message: string): AgentCliResult {
  return { exitCode: 1, stdout: '', stderr: `Error: ${message}` }
}
