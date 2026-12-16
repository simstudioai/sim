import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'

const organizationParamsSchema = z.object({ id: z.string().min(1) })
const retiredWorkspaceParamsSchema = organizationParamsSchema.extend({
  workspaceId: z.string().min(1),
})

const retiredWorkspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The member who left; null once their account is deleted. */
  member: z
    .object({ userId: z.string(), name: z.string().nullable(), email: z.string().nullable() })
    .nullable(),
  retiredAt: z.string(),
  /** When the daily sweep deletes it, unless it is restored or transferred first. */
  deletesAt: z.string(),
})

/** Workspaces of members who left the organization, oldest first. Organization admins only. */
export const listRetiredWorkspacesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/retired-workspaces',
  params: organizationParamsSchema,
  query: z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(512).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      workspaces: z.array(retiredWorkspaceSchema),
      nextCursor: z.string().nullable(),
    }),
  },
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
