import type { EmbeddedCliIdentity } from 'sim/embed'
import { markCopilotOrganizationRequest } from '@/lib/api/server/routes/copilot-request'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { knowledgeDelegationPolicy } from '@/lib/knowledge/application/authorization'
import type { AgentCliExecutionContext } from '@/lib/mothership/agent-cli'
import type { OrganizationSearchCommand } from '@/lib/mothership/agent-cli/approval'
import { executePreparedCliRequest, prepareCliSession } from '@/lib/mothership/agent-cli/execute'
import { createScopedCliTransport } from '@/lib/mothership/agent-cli/scoped-transport'
import { createTracedCliTransport } from '@/lib/mothership/agent-cli/traced-transport'
import { agentCliFail } from '@/lib/mothership/agent-cli/types'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  createTrustedOrganizationCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import { runHoldsGrants } from '@/lib/mothership/auth/run-authority'
import { authorizeOrganizationChatDelegation } from '@/lib/mothership/chat/organization-chats'
import {
  createRegistryContentGate,
  dispatchUnderContentGate,
} from '@/lib/mothership/content-delivery'
import type { AgentCliRawResult, AgentCliRequest } from '@/lib/mothership/generated/agent-cli'

const refuseFile = () =>
  Promise.reject(
    new Error(
      'A person approves this change from the command itself, so write the value in it instead of passing a file.'
    )
  )

/** Flags whose value is a secret. A chat keeps the commands it runs, so it never takes one. */
const SECRET_FLAGS = ['--oauth-client-secret', '--headers']

const namesSecret = (argv: readonly string[]) =>
  argv.some((arg) => SECRET_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)))

/**
 * Runs a Search command on the organization a chat belongs to, as the person in it. It reaches
 * that one organization's routes and nothing else, whatever organization the command names.
 */
export async function executeOrganizationSearchCliRequest(
  request: AgentCliRequest,
  context: AgentCliExecutionContext,
  { organizationId, changes, shownInFull }: OrganizationSearchCommand & { organizationId: string }
): Promise<AgentCliRawResult> {
  if (changes && !context.toolApprovalsEnabled)
    return agentCliFail(
      'This changes Search for the whole organization, so a person must approve it, and nobody can be asked here. Tell them to run it themselves with the Sim CLI or in Settings.'
    )
  if (request.invocation.kind === 'cli' && namesSecret(request.invocation.argv))
    return agentCliFail(
      "A chat keeps what is written in it, so it cannot take a client secret or headers. Ask an admin to enter them in the organization's Integrations settings."
    )
  if (!context.chatId)
    throw new OrchestrationError(
      'forbidden',
      'Organization Search commands need an organization chat'
    )
  const invocation = {
    userId: context.userId,
    userIsActing: runHoldsGrants(context),
    organizationId,
    chatId: context.chatId,
  }
  await authorizeOrganizationChatDelegation.execute({
    principal: createTrustedOrganizationCopilotPrincipal(
      { ...invocation, delegationId: `cli:${invocation.chatId}` },
      {
        audience: knowledgeDelegationPolicy.audience,
        ttlMs: COPILOT_APPLICATION_DELEGATION_TTL_MS,
      }
    ),
  })
  const { endpoint, sessionKey, files, resources } = prepareCliSession({
    ...context,
    workspaceId: undefined,
    organizationId,
  })
  const routes = createTracedCliTransport(
    endpoint,
    createScopedCliTransport(endpoint, {
      admitRequest(forwarded, route) {
        if (route.params.organizationId !== organizationId)
          return Response.json(
            { error: { code: 'NOT_FOUND', message: 'Organization not found' } },
            { status: 404 }
          )
        markCopilotOrganizationRequest(forwarded, invocation)
        return undefined
      },
    })
  )
  const gate = createRegistryContentGate({
    registry: context.resolvedSecretTraceRegistry,
    organizationId,
    actorUserId: context.userId,
  })
  const identity = {
    endpoint,
    /** Required by the embedded client, opaque, and never valid on the public API. */
    apiKey: 'mothership-in-process',
    transport: async (input, init) =>
      (await dispatchUnderContentGate(gate, () => routes(input, init))).response,
    ...(context.signal ? { signal: context.signal } : {}),
  } satisfies EmbeddedCliIdentity
  return executePreparedCliRequest(request, {
    identity,
    sessionKey,
    files,
    resources,
    ...(shownInFull ? { readFile: refuseFile } : {}),
    augment: () => Promise.reject(new Error('Organization Search commands have no augmentations')),
  })
}
