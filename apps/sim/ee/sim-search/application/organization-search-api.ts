import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import type { z } from 'zod'
import type { liveSearchMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { trackSearchRequest } from '@/lib/billing/search-requests/track'
import type { OperationUseCase } from '@/lib/core/application'
import { withApiKeyCallAudit } from '@/lib/knowledge/application/api-key-audit'
import { organizationForms } from '@/lib/knowledge/application/operations'
import { recordMemberActivity } from '@/lib/organizations/member-activity/record'
import { projectOrganizationToolResult } from '@/ee/sim-search/application/organization-tool-result'
import { searchOrganizationSources } from '@/ee/sim-search/application/organization-tools'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const operation = organizationForms.search

interface SearchOrganizationInput {
  organizationId: string
  search: z.output<typeof liveSearchMcpSchema>
}

type OrganizationSearchResult = Awaited<ReturnType<typeof searchOrganizationSources>>

/**
 * One search of an organization's sources over the API: the same search, projection and size limit as
 * the Search MCP `search` tool. It is never added to the person's recent searches, and counts toward
 * their adoption as API use.
 */
export const searchOrganization: OperationUseCase<
  typeof operation,
  SearchOrganizationInput,
  OrganizationSearchResult
> = {
  operation,
  execute: ({ principal, input: { organizationId, search }, request }) =>
    withApiKeyCallAudit(
      { principal, organizationId, operation, tool: 'search', request },
      async () => {
        const registry = new ResolvedSecretTraceRegistry()
        const signal = request?.signal ?? new AbortController().signal
        const result = await trackSearchRequest(
          { principal, organizationId, type: 'search', surface: 'api', signal },
          async () =>
            projectOrganizationToolResult(
              await searchOrganizationSources({
                principal,
                organizationId,
                input: search,
                registry,
                signal,
                request,
                surface: 'api',
              }),
              registry
            ).value
        )
        recordMemberActivity({
          // actorless-unsupported: only the public search endpoint calls this, and the operation refuses any key or token that is not a person's; no workflow run reaches it.
          userId: requirePrincipalSubjectUserId(principal),
          surface: 'api',
          scope: { kind: 'organization', organizationId },
        })
        return result
      }
    ),
}
