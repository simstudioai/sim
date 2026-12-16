import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { workspaceParamsSchema } from '@/lib/api/contracts/workspaces'
import { workspaceBudgetUpdateSchema } from '@/lib/billing/application/usage-limit-validation'

/** A workspace's monthly credit budget and its standing this budget month (values in credits). */
const workspaceBudgetSchema = z.object({
  /** The monthly budget; null when the workspace has none. */
  creditLimit: z.number().nullable(),
  creditsUsed: z.number(),
  /** Whether the budget is used up, from the same dollar comparison admission makes. */
  exhausted: z.boolean(),
  /** The budget month, `[start, end)`, as ISO timestamps. */
  period: z.object({ start: z.string(), end: z.string() }),
  /** The workspace's pending budget increase request; always null until requests exist. */
  pendingRequestId: z.string().nullable(),
})

export type WorkspaceBudgetData = z.infer<typeof workspaceBudgetSchema>

const workspaceBudgetResponseSchema = z.object({
  success: z.boolean(),
  data: workspaceBudgetSchema,
})

const organizationWorkspaceParamsSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
})

const organizationWorkspaceBudgetPath =
  '/api/organizations/[id]/workspaces/[workspaceId]/usage-limit'

/** The admin's view adds whether the workspace can take a budget: member workspaces cannot. */
const organizationWorkspaceBudgetSchema = workspaceBudgetSchema.extend({
  teamWorkspace: z.boolean(),
})

export type OrganizationWorkspaceBudgetData = z.infer<typeof organizationWorkspaceBudgetSchema>

export const getOrganizationWorkspaceBudgetContract = defineRouteContract({
  method: 'GET',
  path: organizationWorkspaceBudgetPath,
  params: organizationWorkspaceParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ success: z.boolean(), data: organizationWorkspaceBudgetSchema }),
  },
})

export const setOrganizationWorkspaceBudgetContract = defineRouteContract({
  method: 'PUT',
  path: organizationWorkspaceBudgetPath,
  params: organizationWorkspaceParamsSchema,
  body: workspaceBudgetUpdateSchema,
  response: { mode: 'json', schema: workspaceBudgetResponseSchema },
})

export const clearOrganizationWorkspaceBudgetContract = defineRouteContract({
  method: 'DELETE',
  path: organizationWorkspaceBudgetPath,
  params: organizationWorkspaceParamsSchema,
  response: { mode: 'json', schema: workspaceBudgetResponseSchema },
})

export const getWorkspaceBudgetContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/usage-limit',
  params: workspaceParamsSchema,
  response: { mode: 'json', schema: workspaceBudgetResponseSchema },
})
