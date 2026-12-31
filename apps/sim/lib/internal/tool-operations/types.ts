import type { Principal } from '@sim/auth/principal'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import type { InternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import type { FalAICostMetadata } from '@/lib/tools/falai-pricing'
import type { ExecutorDelegationOrigin } from '@/executor/types'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import type { ToolResponse } from '@/tools/types'

/** Typed implementation used by a registered internal tool operation handler. */
export type InternalToolOperationImplementation<P> = (
  params: P,
  signal?: AbortSignal,
  context?: InternalToolOperationContext
) => Promise<ToolResponse> | ToolResponse

/** A service-account credential the executor authorized, and the tool service it was bound to. */
export interface AuthorizedServiceAccountCredential {
  credentialId: string
  service: string
}

/** Trusted runtime scope shared by every in-process tool operation. */
export interface InternalToolOperationContext {
  workflowId: string
  workspaceId?: string
  organizationId?: string
  executionId?: string
  userId?: string
  /** The person the run's group gates decide about, `null` for none; absent outside a run. */
  governedUserId?: string | null
  /** Whether that person's access grants count: only when they are the one acting. */
  governedSubjectHoldsGrants?: boolean
  executorDelegationOrigin?: ExecutorDelegationOrigin
  /**
   * The saved service-account credential the executor authorized for this call,
   * set only from its own credential resolution, never from tool input.
   * Operations that resolve a credential server-side (AWS session keys, saved SQL
   * connections) read it.
   */
  authorizedServiceAccountCredential?: AuthorizedServiceAccountCredential
  /** Trusted source block for saved MCP operation restrictions. */
  mcpBlockId?: string
  /**
   * Authorize and validate the call as a live one would, then answer without sending it: set by
   * the executor for an MCP write the run's side-effect policy holds back, never from tool input.
   */
  checkOnly?: boolean
  /**
   * Authenticated direct caller, supplied by an authorized use case, never tool input. A
   * delegated principal carries that use case's audience; rebind it before another use case.
   */
  callerPrincipal?: Principal
  copilotToolExecution?: boolean
  /** Whether a Chat tool call's user is the person its turn answers; see `TurnSecretAuthority`. */
  userIsActing?: boolean
  copilotInteractionMode?: 'interactive' | 'headless'
  requestMode?: string
  /**
   * A background read for the organization with a member's own crawling-bound account, set only by
   * `lib/mothership/sources`. Read tools alone accept it in place of a workspace.
   */
  organizationSourceRead?: boolean
  chatId?: string
  /** The chat run a Chat tool call belongs to. */
  runId?: string
  toolCallId?: string
  billingAttribution?: BillingAttributionSnapshot
  callChain?: string[]
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
  largeValueExecutionIds?: string[]
  largeValueKeys?: string[]
  fileKeys?: string[]
  allowLargeValueWorkflowScope?: boolean
}

export interface InternalToolOperationCall {
  toolId: string
  input?: unknown
  headers: Headers
  context: InternalToolOperationContext
  requestId: string
  signal?: AbortSignal
  /**
   * Receives what a completed job cost on Sim's fal key, before delivery can fail. Setting it makes
   * the tool executor bill an undelivered job, so the operation files none with Chat's service meter.
   */
  onFalCost?: (cost: FalAICostMetadata) => void
}

export type InternalToolOperationResult = Response | InternalToolFileResult

export type InternalToolOperationHandler<Result = Response> = (
  request: InternalToolOperationCall
) => Promise<Result>

/** Whether `userId`'s access grants count for this call: they are the run's acting person. */
export function internalToolHoldsGrants(
  context: Pick<InternalToolOperationContext, 'governedUserId' | 'governedSubjectHoldsGrants'>,
  userId: string
): boolean {
  return context.governedSubjectHoldsGrants === true && context.governedUserId === userId
}
