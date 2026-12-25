import type { Principal } from '@sim/auth/principal'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import type { InternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import {
  type ActingSubject,
  authenticatedPerson,
  type PersonSubject,
  standInPerson,
} from '@/lib/permission-groups/governed-subject'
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
  /** Who the call's group gates decide about; absent when what made the context did not say. */
  governedSubject?: ActingSubject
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

/** The call's user as a permission subject: acting only when they are its acting person. */
export function internalToolSubject(
  context: Pick<InternalToolOperationContext, 'governedSubject'>,
  userId: string
): PersonSubject {
  const { governedSubject } = context
  return governedSubject?.isActing && governedSubject.userId === userId
    ? authenticatedPerson(userId)
    : standInPerson(userId)
}
