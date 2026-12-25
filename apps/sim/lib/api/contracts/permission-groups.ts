import { z } from 'zod'
import {
  booleanQueryFlagSchema,
  organizationIdSchema,
  queryListSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  permissionGroupConfigSchema,
  permissionGroupReadShape,
} from '@/lib/permission-groups/fields'

/**
 * The wire shape of a resolved config: every key present, in registry order.
 *
 * Built from the same field registry as the write schema and the tolerant
 * parser, because the group editor's dirty check compares stringified configs —
 * a key this schema omitted, or ordered differently, would read as an unsaved
 * change forever.
 */
export const permissionGroupFullConfigSchema = z.object(permissionGroupReadShape)

/** Route params for organization-scoped permission-group collection routes (`id` = organizationId). */
const permissionGroupParamsSchema = z.object({
  id: organizationIdSchema,
})

/** Route params for a single permission group (`id` = organizationId, `groupId` = permission group id). */
const permissionGroupDetailParamsSchema = z.object({
  id: organizationIdSchema,
  groupId: z.string().min(1),
})

/** A workspace a permission group targets (id + display name). */
const permissionGroupWorkspaceRefSchema = z.object({
  id: z.string(),
  name: z.string(),
})
export type PermissionGroupWorkspaceRef = z.output<typeof permissionGroupWorkspaceRefSchema>

const permissionGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  config: permissionGroupFullConfigSchema,
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  creatorName: z.string().nullable(),
  creatorEmail: z.string().nullable(),
  isDefault: z.boolean(),
  /**
   * Workspaces this group targets. Empty for the default group (which governs
   * every workspace) and for a non-default group scoped to nothing.
   */
  workspaces: z.array(permissionGroupWorkspaceRefSchema),
})
export type PermissionGroup = z.output<typeof permissionGroupSchema>

const permissionGroupWriteSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  config: permissionGroupFullConfigSchema,
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  isDefault: z.boolean(),
  /** Ids of targeted workspaces (empty for the default group). */
  workspaceIds: z.array(z.string()),
})

const userPermissionConfigQuerySchema = z.object({
  workspaceId: z.string().min(1),
})

export const userPermissionConfigSchema = z.object({
  permissionGroupId: z
    .string()
    .nullable()
    .describe('Identifier of the group governing the caller; null when no group applies.'),
  groupName: z.string().nullable().describe('Name of the governing permission group.'),
  config: permissionGroupFullConfigSchema
    .nullable()
    .describe(
      'Effective group settings. True disables a boolean capability; null allowlists allow all values and empty allowlists allow none. `allowSearchApi` says only whether this group turns on the Search API, not whether the caller has it: that comes from the organization default group and the caller’s grants. Null config means no group applies.'
    ),
  entitled: z.boolean().describe('Whether organization permission governance is active.'),
  organizationId: z
    .string()
    .nullable()
    .describe('Organization that owns the workspace; null for a personal workspace.'),
  isOrgAdmin: z
    .boolean()
    .describe('Whether the caller is an owner or administrator of the workspace’s organization.'),
  managesPersonalApiKeys: z
    .boolean()
    .optional()
    .describe(
      'Whether the caller has personal API keys to manage. Where their group withholds API keys, true only when they hold one or may create a Search key.'
    ),
  invitationApproval: z
    .enum(['none', 'required', 'unavailable'])
    .optional()
    .describe(
      'How the caller’s group’s invitation approval applies to their invitations to this workspace: `required` when it applies here (an organization owner or admin still adds members directly), `unavailable` when it applies and they are not an owner or admin while the organization has access requests turned off, so their invitations fail, and `none` otherwise, including in a member workspace.'
    ),
})
export type UserPermissionConfig = z.output<typeof userPermissionConfigSchema>

/** Upper bound on how many workspaces a single group can explicitly target. */
const MAX_PERMISSION_GROUP_WORKSPACES = 500

const workspaceIdsSchema = z.array(z.string().min(1)).max(MAX_PERMISSION_GROUP_WORKSPACES)

/**
 * The one cross-field scope rule shared by create and update: the organization
 * default group governs every workspace, so it cannot also name specific
 * workspaces (they would be silently dropped server-side). "Org-wide" is
 * definitionally `isDefault` — there is no separate flag — so a default group
 * with no `workspaceIds` is already the all-workspaces case and needs no
 * assertion here.
 *
 * Other scope rules are enforced by the shared manager: a non-default group targets the
 * workspaces in `workspaceIds`, a workspace listed by another non-default group is refused, and
 * creation requires the list. An empty one is allowed: the group then restricts nothing until a
 * workspace is added.
 */
function refineWorkspaceScope(
  body: { workspaceIds?: string[]; isDefault?: boolean },
  ctx: z.RefinementCtx
) {
  if (body.isDefault === true && body.workspaceIds && body.workspaceIds.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['workspaceIds'],
      message: 'The default group governs all workspaces and cannot target specific workspaces',
    })
  }
}

export const createPermissionGroupBodySchema = z
  .object({
    name: z
      .string({ error: 'name is required' })
      .trim()
      .min(1, 'name is required')
      .max(100, 'name cannot exceed 100 characters')
      .describe('Group name, unique within the organization.'),
    description: z
      .string()
      .trim()
      .max(500, 'description cannot exceed 500 characters')
      .optional()
      .describe('Optional group description.'),
    config: permissionGroupConfigSchema.optional(),
    isDefault: z
      .boolean()
      .optional()
      .describe(
        'Whether the group is the organization default, which governs every workspace no other group lists. Making a group the default turns the previous default into an ordinary group with no workspaces.'
      ),
    workspaceIds: workspaceIdsSchema
      .optional()
      .describe(
        'Workspace identifiers for a non-default group. Required on creation. A workspace another non-default group lists is refused with a 409 naming that group. With an empty list the group restricts no one.'
      ),
  })
  .superRefine(refineWorkspaceScope)
export type CreatePermissionGroupBody = z.input<typeof createPermissionGroupBodySchema>

export const updatePermissionGroupBodySchema = z
  .object({
    name: z
      .string({ error: 'name is required' })
      .trim()
      .min(1, 'name is required')
      .max(100, 'name cannot exceed 100 characters')
      .describe('Group name, unique within the organization.')
      .optional(),
    description: z
      .string()
      .trim()
      .max(500, 'description cannot exceed 500 characters')
      .nullable()
      .optional()
      .describe(
        'Group description. Null or an empty string clears it; omission leaves it unchanged.'
      ),
    config: permissionGroupConfigSchema.optional(),
    isDefault: z
      .boolean()
      .optional()
      .describe(
        'Whether the group is the organization default, which governs every workspace no other group lists. Making a group the default turns the previous default into an ordinary group with no workspaces.'
      ),
    workspaceIds: workspaceIdsSchema
      .optional()
      .describe(
        'Replaces every workspace the non-default group lists: send each one to keep. A workspace another non-default group lists is refused with a 409 naming that group. With an empty list the group restricts no one.'
      ),
  })
  .superRefine(refineWorkspaceScope)

/** The settings page's save: it edits a copy it loaded earlier, so it says what it edited from. */
const savePermissionGroupBodySchema = updatePermissionGroupBodySchema.safeExtend({
  configBase: permissionGroupConfigSchema.optional(),
})
export type UpdatePermissionGroupBody = z.input<typeof savePermissionGroupBodySchema>

const successResponseSchema = z.object({
  success: z.literal(true),
})

export const listPermissionGroupsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/permission-groups',
  params: permissionGroupParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      permissionGroups: z.array(permissionGroupSchema).optional(),
      /** Config keys of features this organization is not offered. The groups still carry them. */
      unavailableFeatures: z.array(z.string()).optional(),
    }),
  },
})

export const createPermissionGroupContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/permission-groups',
  params: permissionGroupParamsSchema,
  body: createPermissionGroupBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      permissionGroup: permissionGroupWriteSchema,
    }),
    status: 201,
  },
})

export const getUserPermissionConfigContract = defineRouteContract({
  method: 'GET',
  path: '/api/permission-groups/user',
  query: userPermissionConfigQuerySchema,
  response: {
    mode: 'json',
    schema: userPermissionConfigSchema,
  },
})

export const getPermissionGroupContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/permission-groups/[groupId]',
  params: permissionGroupDetailParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      permissionGroup: permissionGroupWriteSchema.omit({ workspaceIds: true }).extend({
        workspaces: z.array(permissionGroupWorkspaceRefSchema),
      }),
    }),
  },
})

export const updatePermissionGroupContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/permission-groups/[groupId]',
  params: permissionGroupDetailParamsSchema,
  body: savePermissionGroupBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      permissionGroup: permissionGroupWriteSchema,
    }),
  },
})

export const deletePermissionGroupContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/permission-groups/[groupId]',
  params: permissionGroupDetailParamsSchema,
  response: {
    mode: 'json',
    schema: successResponseSchema,
  },
})

/**
 * The organization's workspaces whose name matches `search`, archived ones included unless
 * `includeArchived=false` (the permission-group workspace picker). `ids` narrows the list to those
 * workspaces, to label ids a page already holds. Without `limit` every match comes back in one
 * response, as before paging.
 */
export const listOrganizationWorkspacesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/workspaces',
  params: permissionGroupParamsSchema,
  query: z.object({
    search: z.string().trim().max(200, 'search cannot exceed 200 characters').optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    /** Unbounded like other keyset cursors: it carries the last workspace name, which has no cap. */
    cursor: z.string().min(1).optional(),
    includeArchived: booleanQueryFlagSchema.optional(),
    ids: queryListSchema(z.string(), { canonical: true, max: 100 }).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      workspaces: z.array(permissionGroupWorkspaceRefSchema),
      /** Absent from a server that predates paging, which returned every workspace. */
      nextCursor: z.string().nullable().optional(),
    }),
  },
})
