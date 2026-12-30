import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import {
  readSearchHistory,
  type SearchHistoryEvent,
  updateSearchHistory,
} from '@/lib/knowledge/search/history/repository'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'

export const searchHistoryOperations = {
  list: defineOrganizationOperation({
    id: 'knowledge.search.history.list',
    pageRead: true,
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'knowledge.use',
  }),
  record: defineOrganizationOperation({
    id: 'knowledge.search.history.record',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'knowledge.use',
  }),
  // audit-exempt: edits the person's own private navigation history, as record does.
  removeSources: defineOrganizationOperation({
    id: 'knowledge.search.history.remove_sources',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'knowledge.use',
  }),
  // audit-exempt: edits the person's own private navigation history, as record does.
  clear: defineOrganizationOperation({
    id: 'knowledge.search.history.clear',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'knowledge.use',
  }),
} as const

interface SearchHistoryInput {
  organizationId: string
}
interface RecordSearchHistoryInput extends SearchHistoryInput {
  /** `query` comes only from tabs older than the current release and records nothing. */
  event: Exclude<SearchHistoryEvent, { kind: 'remove-sources' }> | { kind: 'query' }
}
interface RemoveSearchHistorySourcesInput extends SearchHistoryInput {
  urls: readonly string[]
}

/**
 * Private navigation snapshots, not a current source catalog. Reading history does not grant
 * source access; the destination enforces current permissions when the person opens it.
 */
export const listSearchHistory = defineAuthorizedOrganizationUseCase({
  operation: searchHistoryOperations.list,
  authorizeResource: ({ context }) => requireOrganizationSearchAvailable(context.organizationId),
  execute({ context }: OrganizationUseCaseContext<SearchHistoryInput>) {
    return readSearchHistory(context)
  },
})
export const recordSearchHistory = defineAuthorizedOrganizationUseCase({
  operation: searchHistoryOperations.record,
  authorizeResource: ({ context }) => requireOrganizationSearchAvailable(context.organizationId),
  async execute({ input, context }: OrganizationUseCaseContext<RecordSearchHistoryInput>) {
    if (input.event.kind === 'query') return { success: true as const }
    if (!isKnowledgeSourceUrl(input.event.source.url))
      throw new OrchestrationError('validation', 'Source URL must be HTTP(S) without credentials')
    await updateSearchHistory(context, input.event)
    return { success: true as const }
  },
})
/** Takes documents off the person's Recents, each address that one chip stood for. */
export const removeSearchHistorySources = defineAuthorizedOrganizationUseCase({
  operation: searchHistoryOperations.removeSources,
  authorizeResource: ({ context }) => requireOrganizationSearchAvailable(context.organizationId),
  async execute({ input, context }: OrganizationUseCaseContext<RemoveSearchHistorySourcesInput>) {
    await updateSearchHistory(context, { kind: 'remove-sources', urls: input.urls })
    return { success: true as const }
  },
})
/**
 * Empties the person's Recents, for tabs from before Recents were removed one chip at a time.
 * Remove after the next release.
 */
export const clearSearchHistory = defineAuthorizedOrganizationUseCase({
  operation: searchHistoryOperations.clear,
  authorizeResource: ({ context }) => requireOrganizationSearchAvailable(context.organizationId),
  async execute({ context }: OrganizationUseCaseContext<SearchHistoryInput>) {
    const { sources } = await readSearchHistory(context)
    if (sources.length > 0)
      await updateSearchHistory(context, {
        kind: 'remove-sources',
        urls: sources.map((source) => source.url),
      })
    return { success: true as const }
  },
})
