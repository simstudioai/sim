import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { SEARCH_HISTORY_LIMIT } from '@/lib/knowledge/search/history/limits'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'

const searchHistoryParamsSchema = z.object({ id: organizationIdSchema })
const viewedSearchSourceSchema = z.object({
  url: z
    .string()
    .max(4096)
    .refine(isKnowledgeSourceUrl, 'Source URL must be HTTP(S) without credentials'),
  title: z.string().trim().min(1).max(512).optional(),
  siteName: z.string().trim().min(1).max(128).optional(),
  connectorType: z.string().trim().min(1).max(64).optional(),
})
export type ViewedSearchSource = z.output<typeof viewedSearchSourceSchema>

const recordSearchHistoryBodySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('source'), source: viewedSearchSourceSchema }),
  /**
   * Sent by tabs from before search queries stopped being recorded; accepted and ignored so they
   * don't fail during a deploy. Remove with `queries` after the next release.
   */
  z.object({ kind: z.literal('query') }),
])

const searchHistoryResponseSchema = z.object({
  sources: z
    .array(viewedSearchSourceSchema.extend({ viewedAt: z.iso.datetime() }))
    .max(SEARCH_HISTORY_LIMIT),
  /**
   * Search queries are no longer recorded, so this server always sends it empty. Kept, loosely
   * typed, so tabs and servers from before the change still parse each other during a deploy.
   * Remove after the next release.
   */
  queries: z.array(z.unknown()),
})

export const listSearchHistoryContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/search/history',
  params: searchHistoryParamsSchema,
  response: { mode: 'json', schema: searchHistoryResponseSchema },
})
export const recordSearchHistoryContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/history',
  params: searchHistoryParamsSchema,
  body: recordSearchHistoryBodySchema,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
/**
 * Clears the viewer's Recents, for tabs from before Recents were removed one chip at a time.
 * Remove after the next release.
 */
export const clearSearchHistoryContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/search/history',
  params: searchHistoryParamsSchema,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
export const removeSearchHistorySourcesContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/search/history/sources',
  params: searchHistoryParamsSchema,
  body: z.object({ urls: z.array(z.string().min(1).max(4096)).min(1).max(SEARCH_HISTORY_LIMIT) }),
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
