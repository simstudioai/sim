import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'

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
