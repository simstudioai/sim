import { db } from '@sim/db'
import { organizationSearchHistory } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import {
  SEARCH_HISTORY_LIMIT,
  SEARCH_HISTORY_MAX_AGE_MS,
} from '@/lib/knowledge/search/history/limits'

type HistoryRow = typeof organizationSearchHistory.$inferSelect
export type SearchHistory = Pick<HistoryRow, 'sources'>
export type SearchHistoryEvent =
  | { kind: 'source'; source: Omit<HistoryRow['sources'][number], 'viewedAt'> }
  | { kind: 'remove-sources'; urls: readonly string[] }
  | { kind: 'clear' }

interface HistoryOwner {
  organizationId: string
  userId: string
}

function ownerCondition(owner: HistoryOwner) {
  return and(
    eq(organizationSearchHistory.organizationId, owner.organizationId),
    eq(organizationSearchHistory.userId, owner.userId)
  )
}

function recentSources(sources: HistoryRow['sources']): HistoryRow['sources'] {
  const cutoff = Date.now() - SEARCH_HISTORY_MAX_AGE_MS
  return sources
    .filter((source) => Date.parse(source.viewedAt) > cutoff)
    .slice(0, SEARCH_HISTORY_LIMIT)
}

export async function readSearchHistory(owner: HistoryOwner): Promise<SearchHistory> {
  const [row] = await db
    .select({ sources: organizationSearchHistory.sources })
    .from(organizationSearchHistory)
    .where(ownerCondition(owner))
    .limit(1)
  return { sources: recentSources(row?.sources ?? []) }
}

/**
 * One locked row per person and organization makes deduplication and bounds atomic. Search queries
 * are no longer recorded, so every write also empties what older clients left in `queries`.
 */
export async function updateSearchHistory(
  owner: HistoryOwner,
  event: SearchHistoryEvent
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(organizationSearchHistory).values(owner).onConflictDoNothing()
    const [row] = await tx
      .select()
      .from(organizationSearchHistory)
      .where(ownerCondition(owner))
      .for('update')
    const recent = recentSources(row.sources)
    const sources =
      event.kind === 'source'
        ? [
            { ...event.source, viewedAt: new Date().toISOString() },
            ...recent.filter((source) => source.url !== event.source.url),
          ].slice(0, SEARCH_HISTORY_LIMIT)
        : event.kind === 'remove-sources'
          ? recent.filter((source) => !event.urls.includes(source.url))
          : []
    await tx
      .update(organizationSearchHistory)
      .set({ sources, queries: [] })
      .where(ownerCondition(owner))
  })
}
