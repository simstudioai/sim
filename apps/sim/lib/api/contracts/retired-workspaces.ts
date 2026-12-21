import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  RETIRED_WORKSPACE_REPORT_KINDS,
  type RetiredItemBlocker,
  retiredItemsNotMovableDetailsSchema,
  v2MovedRetiredWorkspaceItemsSchema,
  v2MoveRetiredWorkspaceItemsBodySchema,
  v2RetiredWorkspaceCountsSchema,
  v2RetiredWorkspaceItemSchema,
} from '@/lib/api/contracts/v2/retired-workspaces'

const organizationParamsSchema = z.object({ id: z.string().min(1) })
const retiredWorkspaceParamsSchema = organizationParamsSchema.extend({
  workspaceId: z.string().min(1),
})

/** Hands a retired workspace to a member, who owns it from then on; it runs again. */
export const transferRetiredWorkspaceContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/retired-workspaces/[workspaceId]/transfer',
  params: retiredWorkspaceParamsSchema,
  body: z.object({ userId: z.string().min(1) }),
  response: {
    mode: 'json',
    schema: z.object({ workspace: z.object({ id: z.string(), name: z.string() }) }),
  },
})

/** Deletes a retired workspace now rather than at the end of its retention window. */
export const deleteRetiredWorkspaceContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/retired-workspaces/[workspaceId]',
  params: retiredWorkspaceParamsSchema,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})

const retiredWorkspaceReportSchema = z.object({
  workspace: z.object({
    id: z.string(),
    name: z.string(),
    /** The departed member, while their account exists. */
    member: z.object({ name: z.string(), email: z.string() }).nullable(),
    retiredAt: z.string(),
    /** Null while it is kept for a member who is now Search-only. */
    deletesAt: z.string().nullable(),
    /** When it was deleted; null while it can still be transferred or deleted. */
    deletedAt: z.string().nullable(),
  }),
  counts: v2RetiredWorkspaceCountsSchema,
})

/** What a retired workspace holds, counted by kind. Organization admins only. */
export const getRetiredWorkspaceReportContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/retired-workspaces/[workspaceId]/report',
  params: retiredWorkspaceParamsSchema,
  response: { mode: 'json', schema: retiredWorkspaceReportSchema },
})

/** One page of one kind of item a retired workspace holds, in name order. */
export const listRetiredWorkspaceItemsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/retired-workspaces/[workspaceId]/report/items',
  params: retiredWorkspaceParamsSchema,
  query: z.object({
    kind: z.enum(RETIRED_WORKSPACE_REPORT_KINDS),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    /** Unbounded like other keyset cursors: it carries the last item name, which has no cap. */
    cursor: z.string().min(1).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      items: z.array(v2RetiredWorkspaceItemSchema),
      nextCursor: z.string().nullable(),
    }),
  },
})

/** Moves items out of a retired workspace into another workspace of the organization. */
export const moveRetiredWorkspaceItemsContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/retired-workspaces/[workspaceId]/move',
  params: retiredWorkspaceParamsSchema,
  body: v2MoveRetiredWorkspaceItemsBodySchema,
  response: { mode: 'json', schema: v2MovedRetiredWorkspaceItemsSchema },
})

const moveRefusalSchema = z.object({ details: retiredItemsNotMovableDetailsSchema })

/** The items a refused move names, from the response body of its error; null for any other error. */
export function readRetiredItemBlockers(body: unknown): RetiredItemBlocker[] | null {
  const refusal = moveRefusalSchema.safeParse(body)
  return refusal.success ? refusal.data.details.items : null
}
