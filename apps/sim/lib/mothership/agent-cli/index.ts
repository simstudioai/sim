import { countWithheldContent } from '@/lib/core/application'
import { workspaceFreeEngine } from '@/lib/mothership/agent-cli/engines'
import { executeFileCopyCliRequest } from '@/lib/mothership/agent-cli/file-copy'
import {
  executeAgentCliService,
  executeWorkspaceFreeAugmentation,
} from '@/lib/mothership/agent-cli/services'
import { executeWorkspaceCliRequest } from '@/lib/mothership/agent-cli/workspace'
import { withRunCallerScopes } from '@/lib/mothership/auth/run-authority'
import { describeWithheldContent } from '@/lib/mothership/content-delivery/telemetry'
import { getCopilotFileOwnerAdapter } from '@/lib/mothership/file-owners'
import type { AgentCliRawResult, AgentCliRequest } from '@/lib/mothership/generated/agent-cli'
import type { SecretMountPolicy } from '@/lib/mothership/secret-mount-policy'
import type { ServerToolContext } from '@/lib/mothership/tools/server/base-tool'

export interface AgentCliExecutionContext extends Omit<ServerToolContext, 'abortSignal'> {
  /** Null when the run has no caller of its own, as for an unattributed inbox message. */
  secretActorUserId?: string | null
  secretMountPolicy?: SecretMountPolicy
  signal?: AbortSignal
}

/** Dispatches explicit file owners through registered policy adapters; non-file commands retain their scope. */
export async function executeAgentCliRequest(
  request: AgentCliRequest,
  context: AgentCliExecutionContext
): Promise<AgentCliRawResult> {
  const execute = () => executeUncountedAgentCliRequest(request, context)
  // Commands authorize the subject's live role; a callerless inbox run's subject is the owner.
  const { result, withheld } = await countWithheldContent(() =>
    withRunCallerScopes(context.secretActorUserId, execute)
  )
  const note = describeWithheldContent(withheld)
  if (!note) return result
  return { ...result, stderr: result.stderr ? `${result.stderr}\n${note}` : note }
}

async function executeUncountedAgentCliRequest(
  request: AgentCliRequest,
  context: AgentCliExecutionContext
): Promise<AgentCliRawResult> {
  context.signal?.throwIfAborted()
  if (request.invocation.kind === 'file-copy') {
    return executeFileCopyCliRequest(request, context)
  }
  /** Services validate their own targets, including refusing a file owner, so they dispatch first. */
  if (request.invocation.kind === 'service') {
    return executeAgentCliService(request, context)
  }
  if (request.fileOwner) {
    const owner = Object.freeze({ ...request.fileOwner })
    return getCopilotFileOwnerAdapter(owner).executeCli(
      { ...request, fileOwner: owner },
      context,
      owner
    )
  }
  const organizationChat =
    request.workspaceId === undefined &&
    Boolean(context.chatOrganizationId || context.organizationId)
  if (request.invocation.kind === 'stdout' && organizationChat) {
    return executeAgentCliService(request, context)
  }
  if (request.invocation.kind === 'augmentation' && organizationChat) {
    const engine = workspaceFreeEngine(request.invocation.name)
    if (engine)
      return executeWorkspaceFreeAugmentation(request.invocation, engine, request.sink, context)
  }
  return executeWorkspaceCliRequest(request, context)
}
