import type { z } from 'zod'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { WorkspaceSearchFilters } from '@/lib/knowledge/search/filters'
import type { CopilotResourceAdmission } from '@/lib/mothership/auth/application-delegation'
import type { MemberActivitySurface } from '@/lib/organizations/member-activity/record'
import type { ExecutorDelegationOrigin } from '@/executor/types'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

export interface ServerToolContext {
  /** Trusted entry point for Search metering; never read from model arguments. */
  searchSurface?: 'copilot' | 'slack'
  /** Trusted: the person's use this turn counts as, for the integrations its searches reach. */
  memberActivitySurface?: MemberActivitySurface
  requestMode?: string
  assistantSearch?: WorkspaceSearchFilters
  userId: string
  /** Trusted: see `TurnSecretAuthority.userIsActing`. Absent counts no grants. */
  userIsActing?: boolean
  workspaceId?: string
  organizationId?: string
  /** Original organization chat owner when this invocation selected a workspace target. */
  chatOrganizationId?: string
  executionId?: string
  /** Stable, server-issued identity of the tool call currently executing. */
  toolCallId?: string
  /** True only for contexts built by the authenticated Copilot execution pipeline. */
  copilotToolExecution?: boolean
  copilotInteractionMode?: 'interactive' | 'headless'
  /** Whether this turn holds gated calls for the person's decision; absent means nothing asks. */
  toolApprovalsEnabled?: boolean
  copilotResourceAdmission?: CopilotResourceAdmission
  mcpBlockId?: string
  executorDelegationOrigin?: ExecutorDelegationOrigin
  boundWorkflowExecutionId?: string
  billingAttribution?: BillingAttributionSnapshot
  userPermission?: string
  chatId?: string
  messageId?: string
  /**
   * The invoking subagent's channel id (its outer tool_use id). Used to scope
   * the prepare_file_edit -> apply_file_edit intent handoff to a single file subagent
   * so two file agents writing concurrently never consume each other's pending
   * intent. Undefined for main-agent tool calls (which never overlap).
   */
  parentToolCallId?: string
  abortSignal?: AbortSignal
  /** Fires only on explicit user stop, never on passive transport disconnect. */
  userStopSignal?: AbortSignal
  /** Private in-process provenance channel; never copied into tool arguments or results. */
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
}

export function assertServerToolNotAborted(
  context?: ServerToolContext,
  message = 'Request aborted before tool mutation could be applied.'
): void {
  if (context?.userStopSignal?.aborted) {
    const reason = context.userStopSignal.reason
      ? ` (reason: ${String(context.userStopSignal.reason)})`
      : ''
    throw new OrchestrationError('conflict', `${message}${reason}`)
  }
}

/**
 * Base interface for server-side copilot tools.
 *
 * Tools can optionally declare Zod schemas for input/output validation.
 * If provided, the router validates automatically.
 */
export interface BaseServerTool<TArgs = unknown, TResult = unknown> {
  name: string
  execute(args: TArgs, context?: ServerToolContext): Promise<TResult>
  /** Optional Zod schema for input validation */
  inputSchema?: z.ZodType<TArgs>
  /** Optional Zod schema for output validation */
  outputSchema?: z.ZodType<TResult>
  /** Whether these validated arguments change stored data; a delegated read grant refuses them. */
  writes?(args: TArgs): boolean
}
