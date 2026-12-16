import { type Principal, resolvePrincipalSubject } from '@sim/auth/principal'
import { getValidationErrorMessage } from '@/lib/api/server'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import type { ExecutionMaterializationContext } from '@/lib/execution/payloads/materialization.server'
import { executeImageGeneration } from '@/lib/internal/image/operations'
import { imageGenerationInputSchema } from '@/lib/internal/image/schema'
import { createExecutorPrincipalFromExecutionContext } from '@/lib/internal/principals/executor'
import type {
  InternalToolOperationCall,
  InternalToolOperationHandler,
} from '@/lib/internal/tool-operations/types'
import { WORKSPACE_FILES_DELEGATION_AUDIENCE } from '@/lib/workspace-files/application/authorization'

/**
 * The authority reference images are read under: the direct caller's principal, or the run's
 * executor delegation, with the run's file scope. Never the bare user id, which would let a
 * delegation scoped to one workspace read the same person's files in another.
 */
async function resolveReferenceAccess(
  request: InternalToolOperationCall
): Promise<ExecutionMaterializationContext | undefined> {
  const { context } = request
  let principal: Principal | undefined
  if (context.callerPrincipal && !context.executorDelegationOrigin) {
    principal = context.callerPrincipal
  } else if (context.executorDelegationOrigin) {
    principal = await createExecutorPrincipalFromExecutionContext({
      context,
      audience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
    })
  }
  if (!principal) return undefined
  const subject = resolvePrincipalSubject(principal)
  return {
    principal,
    workspaceId: context.workspaceId,
    workflowId: context.workflowId,
    executionId: context.executionId,
    largeValueExecutionIds: context.largeValueExecutionIds,
    fileKeys: context.fileKeys,
    allowLargeValueWorkflowScope: context.allowLargeValueWorkflowScope,
    userId: subject?.kind === 'sim_user' ? subject.userId : undefined,
    requestId: request.requestId,
  }
}

export const executeImageTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  if (!request.context.userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (request.toolId !== 'image_generate') {
    return Response.json({ error: `Unsupported image tool: ${request.toolId}` }, { status: 500 })
  }

  let serializedInput: string
  try {
    serializedInput = JSON.stringify(request.input) ?? ''
  } catch {
    return Response.json({ error: 'Invalid request data' }, { status: 400 })
  }
  if (Buffer.byteLength(serializedInput, 'utf8') > DEFAULT_MAX_JSON_BODY_BYTES) {
    return Response.json(
      {
        error: `Request body exceeds the maximum allowed size of ${DEFAULT_MAX_JSON_BODY_BYTES} bytes`,
      },
      { status: 413 }
    )
  }

  const parsed = imageGenerationInputSchema.safeParse(request.input)
  if (!parsed.success) {
    return Response.json(
      { error: getValidationErrorMessage(parsed.error, 'Invalid request data') },
      { status: 400 }
    )
  }

  const referenceAccess = parsed.data.referenceImages?.length
    ? await resolveReferenceAccess(request)
    : undefined

  return executeImageGeneration(parsed.data, {
    headers: request.headers,
    userId: request.context.userId,
    workspaceId: request.context.workspaceId,
    workflowId: request.context.workflowId,
    executionId: request.context.executionId,
    requestId: request.requestId,
    signal: request.signal,
    referenceAccess,
    onFalCost: request.onFalCost,
  })
}
