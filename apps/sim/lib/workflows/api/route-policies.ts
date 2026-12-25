import type {
  PersonalApiKeyPrincipal,
  Principal,
  SessionPrincipal,
  WorkspaceApiKeyPrincipal,
} from '@sim/auth/principal'
import { boundAnswerFindings, SOURCE_REFUSAL_CODES } from '@sim/workflow-code/diagnostics'
import type { NextResponse } from 'next/server'
import { actionableApiKeyError } from '@/lib/api-key/policy-messages'
import { apiKeyPrincipal } from '@/lib/api-key/principal'
import { authenticateApiKeyFromHeader, updateApiKeyLastUsed } from '@/lib/api-key/service'
import { v2CancelWorkflowRunDataSchema } from '@/lib/api/contracts/v2/workflows'
import {
  createInternalResourceConcealmentPolicy,
  createInternalSessionOrExecutorAuth,
  createV2ResourceConcealmentPolicy,
  extendInternalErrorPolicy,
  type InternalAuthPolicy,
  type InternalErrorPolicy,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalSessionAuth,
  InternalUnauthenticatedError,
  type V2ErrorPolicy,
  v2OrchestrationErrorPolicy,
} from '@/lib/api/server/routes'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { WorkflowRunAlreadyTerminalError } from '@/lib/execution/workflow-run-already-terminal-error'
import {
  projectInternalSourceSlotBusy,
  renderSourceSlotBusy,
} from '@/lib/workflows/api/source-slots'
import { WORKFLOW_DELEGATION_AUDIENCE } from '@/lib/workflows/application/authorization'
import { WorkflowImportError } from '@/lib/workflows/application/import-error'
import { WorkflowOperationsNotAppliedError } from '@/lib/workflows/application/operations-error'
import {
  WorkflowSourceNameTakenError,
  WorkflowSourceRejectedError,
  WorkflowSourceStaleError,
} from '@/lib/workflows/application/source-error'
import { WorkspaceOperationConflict } from '@/lib/workspaces/operations/receipts'
import {
  v2CaughtOrchestrationError,
  v2Data,
  v2ErrorForOrchestration,
} from '@/app/api/v2/lib/response'

function v2CancelRunErrorResponse(error: unknown) {
  if (error instanceof WorkflowRunAlreadyTerminalError) {
    // A terminal run is a `200` no-op: nothing was cancelled, so `success` is false.
    return v2Data(
      v2CancelWorkflowRunDataSchema.parse({
        success: false,
        runId: error.executionId,
        redisAvailable: true,
        durablyRecorded: false,
        locallyAborted: error.locallyAborted,
        pausedCancelled: false,
        reason: error.executionStatus === 'completed' ? 'already_completed' : 'already_failed',
      })
    )
  }
  return v2CaughtOrchestrationError(error)
}

/**
 * The refusals a source apply and a source create share: no slot answers `429` with
 * `Retry-After`, refused source answers `400` (`413` for a size limit) with its line-pinned
 * diagnostics, and a name taken in the folder answers `409` with `SOURCE_NAME_TAKEN`.
 */
function renderWorkflowSourceRefusal(error: unknown): NextResponse | undefined {
  const busy = renderSourceSlotBusy(error)
  if (busy) return busy
  if (error instanceof WorkflowSourceRejectedError) {
    return v2ErrorForOrchestration(error.code, error.message, {
      code: SOURCE_REFUSAL_CODES.rejected,
      diagnostics: boundAnswerFindings(error.diagnostics),
    })
  }
  if (error instanceof WorkflowSourceNameTakenError) {
    return v2ErrorForOrchestration(error.code, error.message, {
      code: SOURCE_REFUSAL_CODES.nameTaken,
      name: error.workflowName,
    })
  }
  return undefined
}

export const v2WorkflowErrorPolicies = {
  default: v2OrchestrationErrorPolicy,
  import: {
    render(error) {
      if (error instanceof WorkflowImportError || error instanceof WorkspaceOperationConflict) {
        return v2ErrorForOrchestration(error.code, error.message, error.details)
      }
      return v2CaughtOrchestrationError(error)
    },
  } satisfies V2ErrorPolicy,
  concealWorkflowAuthorization: createV2ResourceConcealmentPolicy({
    notFoundMessage: 'Workflow not found',
  }),
  /**
   * A workflow's source read: concealed as {@link v2WorkflowErrorPolicies.concealWorkflowAuthorization}
   * does, and refused for want of a slot with `429` and `Retry-After`.
   */
  concealWorkflowSourceRead: createV2ResourceConcealmentPolicy({
    notFoundMessage: 'Workflow not found',
    render(error) {
      return renderSourceSlotBusy(error) ?? v2CaughtOrchestrationError(error)
    },
  }),
  /**
   * Conceals cross-tenant reads exactly as
   * {@link v2WorkflowErrorPolicies.concealWorkflowAuthorization} does, and adds
   * the refusals a graph write has structured detail for: an `atomic` batch
   * that could not be applied whole answers `409` carrying the declined
   * operations and the block inputs that would have been dropped, refused
   * workflow source answers `400` (`413` for a size limit) with its line-pinned
   * diagnostics, stale
   * source answers `409` with the current fingerprint, and a source rename onto
   * a name taken meanwhile answers `409` with `SOURCE_NAME_TAKEN`, so a pipeline
   * can act on each without a second request. A source plan refused for want of a
   * slot answers `429` with `Retry-After`, as does a source apply or dry run.
   */
  concealWorkflowGraphAuthorization: createV2ResourceConcealmentPolicy({
    notFoundMessage: 'Workflow not found',
    render(error) {
      const refusal = renderWorkflowSourceRefusal(error)
      if (refusal) return refusal
      if (error instanceof WorkflowOperationsNotAppliedError) {
        return v2ErrorForOrchestration(error.code, error.message, {
          code: 'OPERATIONS_NOT_APPLIED',
          skipped: error.skipped,
          droppedInputs: error.droppedInputs,
        })
      }
      if (error instanceof WorkflowSourceStaleError) {
        return v2ErrorForOrchestration(error.code, error.message, {
          code: SOURCE_REFUSAL_CODES.stale,
          currentFingerprint: error.currentFingerprint,
        })
      }
      return v2CaughtOrchestrationError(error)
    },
  }),
  /**
   * Creating a workflow from source: an unreachable workspace is concealed as absent, refused
   * source answers `400` (`413` for a size limit) with its line-pinned diagnostics, as an apply
   * does, and a name already taken in the folder answers `409` with `details.code`
   * `SOURCE_NAME_TAKEN`, which a client tells apart from a stale apply's `SOURCE_STALE`. A create
   * or dry run refused for want of a slot answers `429` with `Retry-After`, as an apply does.
   */
  concealWorkspaceSourceCreate: createV2ResourceConcealmentPolicy({
    notFoundMessage: 'Workspace not found',
    render(error) {
      return renderWorkflowSourceRefusal(error) ?? v2CaughtOrchestrationError(error)
    },
  }),
  concealRunAuthorization: createV2ResourceConcealmentPolicy({
    notFoundMessage: 'Run not found',
  }),
  cancelRun: createV2ResourceConcealmentPolicy({
    notFoundMessage: 'Run not found',
    render: v2CancelRunErrorResponse,
  }),
} as const

export const internalWorkflowSessionOrExecutorAuth = createInternalSessionOrExecutorAuth({
  audience: WORKFLOW_DELEGATION_AUDIENCE,
})

type WorkflowApiKeyPrincipal = PersonalApiKeyPrincipal | WorkspaceApiKeyPrincipal

async function authenticateWorkflowApiKey(rawApiKey: string): Promise<WorkflowApiKeyPrincipal> {
  const result = await authenticateApiKeyFromHeader(rawApiKey)
  if (!result.success) {
    throw new InternalUnauthenticatedError(actionableApiKeyError(result.error) ?? 'Unauthorized')
  }
  const principal = apiKeyPrincipal(result)
  updateApiKeyLastUsed(principal.keyId)
  return principal
}

export const internalWorkflowSessionOrApiKeyAuth: InternalAuthPolicy<
  SessionPrincipal | WorkflowApiKeyPrincipal
> = {
  async authenticate(request) {
    const rawApiKey = request.headers.get('x-api-key')
    if (!rawApiKey) return internalSessionAuth.authenticate()
    return authenticateWorkflowApiKey(rawApiKey)
  },
}

export const internalWorkflowReadAuth: InternalAuthPolicy<Principal> = {
  async authenticate(request, params) {
    const rawApiKey = request.headers.get('x-api-key')
    if (!rawApiKey) {
      return internalWorkflowSessionOrExecutorAuth.authenticate(request, params)
    }
    return authenticateWorkflowApiKey(rawApiKey)
  },
}

function legacyWorkflowErrorCode(message: string): string {
  return message.toUpperCase().replace(/\s+/g, '_')
}

export const WORKFLOW_NOT_FOUND_MESSAGE = 'Workflow not found'

/**
 * Every route built on this policy is scoped to a single workflow, so all of
 * them conceal cross-tenant authorization the way their v2 counterparts do.
 */
export function createInternalWorkflowErrorPolicy(fallback: string): InternalErrorPolicy {
  if (!fallback.trim()) throw new Error('Internal workflow error fallback is required')
  return createInternalResourceConcealmentPolicy({
    notFoundMessage: WORKFLOW_NOT_FOUND_MESSAGE,
    base: {
      project(error) {
        const classified = asOrchestrationError(error)
        if (!classified) return null
        return internalErrorResponse(statusForOrchestrationError(classified.code), {
          error: classified.message,
          code: legacyWorkflowErrorCode(classified.message),
        })
      },
      unhandled() {
        return internalErrorResponse(500, {
          error: fallback,
          code: legacyWorkflowErrorCode(fallback),
        })
      },
    },
  })
}

/**
 * Internal-surface counterparts of {@link v2WorkflowErrorPolicies} for the
 * workflow routes that project plain orchestration errors.
 */
const concealInternalWorkflowAuthorization = createInternalResourceConcealmentPolicy({
  base: internalOrchestrationErrorPolicy,
  notFoundMessage: WORKFLOW_NOT_FOUND_MESSAGE,
})

export const internalWorkflowErrorPolicies = {
  concealWorkflowAuthorization: concealInternalWorkflowAuthorization,
  /**
   * The editor's source read (Download as code): concealed as `concealWorkflowAuthorization`
   * does, and refused for want of a slot with `429` and `Retry-After`.
   */
  concealWorkflowSourceRead: extendInternalErrorPolicy(
    concealInternalWorkflowAuthorization,
    projectInternalSourceSlotBusy
  ),
  concealRunAuthorization: createInternalResourceConcealmentPolicy({
    base: internalOrchestrationErrorPolicy,
    notFoundMessage: 'Execution not found',
  }),
} as const
