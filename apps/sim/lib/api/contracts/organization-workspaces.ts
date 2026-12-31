import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'

/**
 * The groups an administrator browses the organization's workspaces by: `team` is every workspace
 * that is not a member's own (managed ones included), `member` the active member workspaces,
 * `retired` the member workspaces of members who left, which are deleted after a retention window,
 * `deleted` the ones already deleted, whose reports remain, and `inactive` the workspaces of any
 * kind nobody has visited or run anything in for 90 days.
 */
export const ORGANIZATION_WORKSPACE_GROUPS = [
  'team',
  'member',
  'retired',
  'deleted',
  'inactive',
] as const
export type OrganizationWorkspaceGroup = (typeof ORGANIZATION_WORKSPACE_GROUPS)[number]

const organizationWorkspaceKindSchema = z.enum(['team', 'member', 'managed'])

/** How each kind of workspace is named to administrators, on the page and in the report email. */
export const ORGANIZATION_WORKSPACE_KIND_LABELS = {
  team: 'Team',
  member: 'Member',
  managed: 'Managed',
} as const satisfies Record<z.output<typeof organizationWorkspaceKindSchema>, string>

const organizationWorkspaceDirectoryEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: organizationWorkspaceKindSchema,
  /** The member a member workspace belongs to; null for other workspaces and once their account is deleted. */
  member: z.object({ userId: z.string(), name: z.string(), email: z.string() }).nullable(),
  retiredAt: z.string().nullable(),
  /**
   * When the daily sweep deletes a retired workspace still retired by then; null for one kept for a
   * member who is now Search-only.
   */
  deletesAt: z.string().nullable(),
  /** When a retired workspace was deleted; set only in the `deleted` group. */
  deletedAt: z.string().nullable(),
  /** How the workspace is used; listed only in the `inactive` group. */
  activity: z
    .object({
      /** The member a member workspace belongs to, otherwise the workspace owner. */
      owner: z.object({ userId: z.string(), name: z.string() }).nullable(),
      /** The last visit by its member or someone with explicit access; null when none is recorded. */
      lastVisitAt: z.string().nullable(),
      /** When anything last ran in it, by any trigger; null when nothing has. */
      lastRunAt: z.string().nullable(),
      memberCount: z.number().int().nonnegative(),
      storageBytes: z.number().nonnegative(),
      /** Workflows with an active deployment. */
      deployedWorkflowCount: z.number().int().nonnegative(),
    })
    .nullable()
    .optional(),
})
export type OrganizationWorkspaceDirectoryEntry = z.output<
  typeof organizationWorkspaceDirectoryEntrySchema
>

/**
 * The organization's workspaces in one group, a page at a time. Team, member and inactive
 * workspaces are in name order, retired ones oldest first, the order they are deleted in, and
 * deleted ones by when they were deleted, newest first. A search matches the workspace name or the
 * name or email of the member it belongs to. Organization admins only.
 */
export const listOrganizationWorkspaceDirectoryContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/workspaces/directory',
  params: z.object({ id: z.string().min(1) }),
  query: z.object({
    group: z.enum(ORGANIZATION_WORKSPACE_GROUPS).default('team'),
    search: z.string().trim().max(200, 'search cannot exceed 200 characters').optional(),
    /** Only the member workspace of this member. */
    memberUserId: z.string().min(1).max(128).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    /** Unbounded like other keyset cursors: it carries the last workspace name, which has no cap. */
    cursor: z.string().min(1).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      workspaces: z.array(organizationWorkspaceDirectoryEntrySchema),
      nextCursor: z.string().nullable(),
    }),
  },
})

const inactiveWorkspaceReportSchema = z.object({
  /** Whether owners and admins get the monthly email of inactive workspaces. */
  enabled: z.boolean(),
})

/** Whether the organization's owners and admins get the monthly inactive workspace report. */
export const getInactiveWorkspaceReportContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/inactive-workspace-report',
  params: z.object({ id: z.string().min(1) }),
  response: { mode: 'json', schema: inactiveWorkspaceReportSchema },
})

/** Turns the monthly inactive workspace report on or off. Organization owners and admins only. */
export const updateInactiveWorkspaceReportContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/inactive-workspace-report',
  params: z.object({ id: z.string().min(1) }),
  body: inactiveWorkspaceReportSchema,
  response: { mode: 'json', schema: inactiveWorkspaceReportSchema },
})
