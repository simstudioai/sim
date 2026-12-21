import { createExecutorPrincipalFromExecutionContext } from '@/lib/internal/principals/executor'
import {
  internalToolHoldsGrants,
  type InternalToolOperationContext,
} from '@/lib/internal/tool-operations/types'
import { createCopilotChatFilePrincipal } from '@/lib/mothership/auth/file-delegation'
import { WORKSPACE_FILES_DELEGATION_AUDIENCE } from '@/lib/workspace-files/application/authorization'
import { bindWorkspaceFilePrincipal } from '@/lib/workspace-files/application/delegated-principal'
import type { FileReader } from '@/lib/workspace-files/file-reader'

async function resolveToolFilePrincipal(context: InternalToolOperationContext) {
  const { workspaceId, userId } = context
  if (!workspaceId) return null
  if (context.callerPrincipal && !context.executorDelegationOrigin) {
    return bindWorkspaceFilePrincipal(context.callerPrincipal, workspaceId, 'tool-file-read')
  }
  /** A run's own Chat turn is still the run's: only a turn outside one reads as its user. */
  if (context.copilotToolExecution && !context.executorDelegationOrigin?.principal) {
    if (!userId) return null
    return createCopilotChatFilePrincipal({
      userId,
      userIsActing: internalToolHoldsGrants(context, userId),
      workspaceId,
      chatId: context.chatId,
    })
  }
  return createExecutorPrincipalFromExecutionContext({
    context,
    audience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
  })
}

/**
 * Who a tool call, or a run reading its own files, reads for: the person or run behind it. Bound
 * once, on first use, so a run that outlives its original principal still reads.
 */
export function createToolFileReader(context: InternalToolOperationContext): FileReader {
  let principal: ReturnType<typeof resolveToolFilePrincipal> | undefined
  return () => {
    principal ??= resolveToolFilePrincipal(context)
    return principal
  }
}
