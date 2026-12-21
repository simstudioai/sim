import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { generateId } from '@sim/utils/id'
import { trackSearchRequest } from '@/lib/billing/search-requests/track'
import type { OperationUseCase } from '@/lib/core/application'
import { recordMemberActivity } from '@/lib/organizations/member-activity/record'
import {
  organizationSearchChat,
  type OrganizationSearchChatInput,
  type OrganizationSearchChatResult,
} from '@/ee/sim-search/application/chat'
import { API_CHAT_SURFACE } from '@/ee/sim-search/application/chat-history'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/**
 * One question to the organization Assistant over the API: the answer the Search MCP `chat` tool
 * gives. An answered question counts toward the person's adoption as API use.
 */
export const askOrganizationAssistant: OperationUseCase<
  typeof organizationSearchChat.operation,
  Omit<OrganizationSearchChatInput, 'surface' | 'resultSecretRegistry' | 'requestId'>,
  OrganizationSearchChatResult
> = {
  operation: organizationSearchChat.operation,
  async execute({ principal, input, request }) {
    const requestId = generateId()
    const result = await trackSearchRequest(
      {
        id: requestId,
        principal,
        organizationId: input.organizationId,
        type: 'answer',
        surface: 'api',
        signal: input.signal,
      },
      () =>
        organizationSearchChat.execute({
          principal,
          input: {
            ...input,
            requestId,
            surface: API_CHAT_SURFACE,
            resultSecretRegistry: new ResolvedSecretTraceRegistry(),
          },
          request,
        })
    )
    recordMemberActivity({
      userId: requirePrincipalSubjectUserId(principal),
      surface: 'api',
      scope: { kind: 'organization', organizationId: input.organizationId },
    })
    return result
  },
}
