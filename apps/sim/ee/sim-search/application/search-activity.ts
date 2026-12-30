import type { SearchOpenSurface } from '@/lib/api/contracts/knowledge/search-activity'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import type { LiveSearchProviderId } from '@/lib/knowledge/search/live-provider-catalog'
import { recordSearchIntegrationActivity } from '@/lib/organizations/member-activity/record'

export const searchActivityOperations = {
  recordOpen: defineOrganizationOperation({
    id: 'knowledge.search.open.record',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'knowledge.use',
  }),
} as const

interface RecordSearchOpenInput {
  organizationId: string
  connectorType: LiveSearchProviderId
  surface: SearchOpenSurface
}

/**
 * Counts a Search result the member opened toward their adoption of its integration: which
 * integration and where, never which result. Kept apart from Search history, so removing a
 * document from Recents leaves the counts alone.
 */
export const recordSearchOpen = defineAuthorizedOrganizationUseCase({
  operation: searchActivityOperations.recordOpen,
  authorizeResource: ({ context }) => requireOrganizationSearchAvailable(context.organizationId),
  async execute({ input, context }: OrganizationUseCaseContext<RecordSearchOpenInput>) {
    recordSearchIntegrationActivity({
      userId: context.userId,
      surface: input.surface,
      scope: { kind: 'organization', organizationId: context.organizationId },
      connectorType: input.connectorType,
      event: { kind: 'open' },
    })
    return { success: true as const }
  },
})
