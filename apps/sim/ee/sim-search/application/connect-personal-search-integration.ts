import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { startOrganizationAccountConnection } from '@/lib/credential-groups/application/organization-accounts'
import { customMcpSourceKey } from '@/lib/custom-mcp/tool-policy'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeOrganizationContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import type { SearchConnectionTarget } from '@/lib/knowledge/search/connection-target'
import { resolvePersonalSearchConnection } from '@/ee/sim-search/application/personal-search-integrations'
import { listCustomSources } from '@/ee/sim-search/lib/custom-sources/store'

interface ConnectPersonalSearchIntegrationInput {
  organizationId: string
  target: SearchConnectionTarget
  oauthCompletionId: string
}

async function customSourceMethod(
  { organizationId, userId }: { organizationId: string; userId: string },
  connectorType: string
) {
  const source = (await listCustomSources(organizationId, userId)).find(
    ({ sourceId }) => customMcpSourceKey(sourceId) === connectorType
  )
  return source && { mcpServerId: source.serverId }
}

/** A user click validates the requested control before starting the ordinary source enrollment. */
export const connectPersonalSearchIntegration = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.connectPersonalSearchIntegration,
  resolveContext: ({ input }: { input: ConnectPersonalSearchIntegrationInput }) =>
    resolveKnowledgeOrganizationContext(input),
  async execute({ principal, input, context, request }) {
    const { target } = await resolvePersonalSearchConnection.execute({ principal, input })
    const method = target.optionId
      ? { optionId: target.optionId }
      : await customSourceMethod(
          {
            organizationId: context.organizationId,
            userId: requirePrincipalSubjectUserId(principal),
          },
          target.connectorType
        )
    if (!method)
      throw new OrchestrationError(
        'validation',
        'Connect this account using the personal credentials form.'
      )
    const result = await startOrganizationAccountConnection.execute({
      principal,
      request,
      input: {
        organizationId: input.organizationId,
        ...method,
        oauthCompletionId: input.oauthCompletionId,
        connectionIntent: target.credentialId
          ? { kind: 'reconnect', credentialId: target.credentialId }
          : { kind: 'create' },
      },
    })
    return {
      url: result.authorizationUrl ?? result.invitationLink,
    }
  },
})
