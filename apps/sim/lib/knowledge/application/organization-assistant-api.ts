import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import type { OperationUseCase } from '@/lib/core/application'
import {
  organizationSearchChat,
  type OrganizationSearchChatInput,
  type OrganizationSearchChatResult,
} from '@/lib/knowledge/application/chat'
import { API_CHAT_SURFACE } from '@/lib/knowledge/application/chat-history'
import { recordMemberActivity } from '@/lib/organizations/member-activity/record'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/**
 * One question to the organization Assistant over the API: the answer the Search MCP `chat` tool
 * gives. An answered question counts toward the person's adoption as API use.
 */
export const askOrganizationAssistant: OperationUseCase<
  typeof organizationSearchChat.operation,
  Omit<OrganizationSearchChatInput, 'surface' | 'resultSecretRegistry'>,
  OrganizationSearchChatResult
> = {
  operation: organizationSearchChat.operation,
  async execute({ principal, input, request }) {
    const result = await organizationSearchChat.execute({
      principal,
      input: {
        ...input,
        surface: API_CHAT_SURFACE,
        resultSecretRegistry: new ResolvedSecretTraceRegistry(),
      },
      request,
    })
    recordMemberActivity({
      userId: requirePrincipalSubjectUserId(principal),
      surface: 'api',
      scope: { kind: 'organization', organizationId: input.organizationId },
    })
    return result
  },
}
