import { CUSTOM_TOOL_DELEGATION_AUDIENCE } from '@/lib/custom-tools/application/authorization'
import {
  type ReadAvailableCustomToolByIdOrTitleInput,
  readAvailableCustomToolByIdOrTitleUseCase,
  readAvailableCustomToolsByIdsUseCase,
} from '@/lib/custom-tools/application/use-cases'
import { createExecutorPrincipalFromExecutionContext } from '@/lib/internal/principals/executor'
import { executeCopilotCustomToolUseCase } from '@/lib/mothership/application/execute-custom-tool-use-case'
import {
  type CopilotExecutionContext,
  requireTrustedCopilotExecutionContext,
} from '@/lib/mothership/auth/application-delegation'
import type { ExecutionContext } from '@/executor/types'

export interface ReadAvailableCustomToolByIdOrTitleAsExecutorInput {
  context: ExecutionContext
  identifier: string
  lookup: ReadAvailableCustomToolByIdOrTitleInput['lookup']
}

export async function readAvailableCustomToolByIdOrTitleAsExecutor({
  context,
  identifier,
  lookup,
}: ReadAvailableCustomToolByIdOrTitleAsExecutorInput) {
  context.abortSignal?.throwIfAborted()
  const principal = await createExecutorPrincipalFromExecutionContext({
    context,
    audience: CUSTOM_TOOL_DELEGATION_AUDIENCE,
  })
  context.abortSignal?.throwIfAborted()
  const { tool } = await readAvailableCustomToolByIdOrTitleUseCase.execute({
    principal,
    input: {
      workspaceId: principal.workspaceId,
      identifier,
      lookup,
    },
  })
  context.abortSignal?.throwIfAborted()
  return tool
}

/**
 * Every custom tool among `toolIds` the run may use, read as the run's executor with one
 * principal and one authorization however many ids there are.
 */
export async function readAvailableCustomToolsByIdsAsExecutor({
  context,
  toolIds,
}: {
  context: ExecutionContext
  toolIds: string[]
}) {
  context.abortSignal?.throwIfAborted()
  const principal = await createExecutorPrincipalFromExecutionContext({
    context,
    audience: CUSTOM_TOOL_DELEGATION_AUDIENCE,
  })
  context.abortSignal?.throwIfAborted()
  const { tools } = await readAvailableCustomToolsByIdsUseCase.execute({
    principal,
    input: { workspaceId: principal.workspaceId, toolIds },
  })
  context.abortSignal?.throwIfAborted()
  return tools
}

export interface ReadAvailableCustomToolByIdOrTitleAsCopilotInput {
  context: CopilotExecutionContext | undefined
  identifier: string
  lookup: ReadAvailableCustomToolByIdOrTitleInput['lookup']
  signal?: AbortSignal
}

/** Resolves a dynamic custom tool through the shared Copilot application boundary. */
export async function readAvailableCustomToolByIdOrTitleAsCopilot({
  context,
  identifier,
  lookup,
  signal,
}: ReadAvailableCustomToolByIdOrTitleAsCopilotInput) {
  signal?.throwIfAborted()
  const trustedContext = requireTrustedCopilotExecutionContext(context)
  const { tool } = await executeCopilotCustomToolUseCase(
    trustedContext,
    readAvailableCustomToolByIdOrTitleUseCase,
    {
      workspaceId: trustedContext.workspaceId,
      identifier,
      lookup,
    }
  )
  signal?.throwIfAborted()
  return tool
}
