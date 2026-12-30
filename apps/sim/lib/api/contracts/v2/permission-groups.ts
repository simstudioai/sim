import { z } from 'zod'
import {
  createPermissionGroupBodySchema,
  updatePermissionGroupBodySchema,
} from '@/lib/api/contracts/permission-groups'
import {
  noInputSchema,
  nonEmptyIdSchema,
  organizationIdSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2PaginationFields,
  v2SearchSchema,
  v2SortFields,
  v2TimestampSchema,
} from '@/lib/api/contracts/v2/shared'
import {
  releasedPermissionGroupReadShape,
  releasedPermissionGroupWriteShape,
  removedPermissionGroupReadShape,
} from '@/lib/permission-groups/fields'

const v2PermissionGroupOrganizationParamsSchema = z.object({
  organizationId: organizationIdSchema.describe('Organization that owns the permission groups.'),
})
const v2PermissionGroupParamsSchema = v2PermissionGroupOrganizationParamsSchema.extend({
  groupId: nonEmptyIdSchema.describe('Permission group identifier.'),
})

export const v2PermissionGroupConfigSchema = z.object({
  ...releasedPermissionGroupReadShape,
  ...removedPermissionGroupReadShape,
})

const v2PermissionGroupSchema = z
  .object({
    id: z.string().describe('Permission group identifier.'),
    organizationId: z.string().describe('Organization that owns the group.'),
    name: z.string().describe('Group name, unique within the organization.'),
    description: z.string().nullable().describe('Optional description of the group.'),
    config: v2PermissionGroupConfigSchema.describe(
      'Resolved group settings. True disables a boolean capability, except `allowSearchApi`, which it grants; null allowlists permit every value and empty allowlists permit none. defaultAgentModel selects the default for new Agent blocks without restricting model selection.'
    ),
    isDefault: z
      .boolean()
      .describe(
        'Whether this is the organization fallback group. It governs every workspace no other group lists. Organization-level actions use the default group.'
      ),
    workspaceIds: z
      .array(z.string())
      .describe(
        'Workspaces governed by a non-default group; it governs everyone in them except organization owners and admins acting for themselves. A workspace belongs to at most one non-default group. Empty for the default group and for a group that targets none.'
      ),
    createdBy: z.string().describe('User who created the group.'),
    createdAt: v2TimestampSchema.describe('When the group was created.'),
    updatedAt: v2TimestampSchema.describe('When the group was last updated.'),
  })
  .meta({
    id: 'V2PermissionGroup',
    title: 'Permission group',
    description:
      'An organization permission group and its resolved settings for human callers. Workspace API keys use their workspace role and operation policy without a user permission group.',
  })

const v2ListPermissionGroupsQuerySchema = z
  .object({
    search: v2SearchSchema.describe('Case-insensitive substring match against the group name.'),
    ...v2SortFields(['name', 'createdAt', 'updatedAt'] as const, {
      sortBy: 'createdAt',
      sortOrder: 'desc',
    }),
    ...v2PaginationFields({ description: 'Maximum permission groups to return per page.' }),
  })
  .strict()
const configPatchSchema = z
  .object({
    ...releasedPermissionGroupWriteShape,
    disableLogExport: z.boolean().optional().meta({
      deprecated: true,
      description:
        'Deprecated and ignored: logs export was removed, so there is nothing to withhold.',
    }),
  })
  .strict()

export const v2CreatePermissionGroupBodySchema = createPermissionGroupBodySchema
  .safeExtend({
    workspaceIds: createPermissionGroupBodySchema.shape.workspaceIds.describe(
      'Workspace IDs targeted by a non-default group. Required when creating a non-default group; omit for a default group. With an empty list the group restricts no one.'
    ),
    config: configPatchSchema
      .describe('Group settings to set. Omitted keys use the default permission configuration.')
      .optional(),
  })
  .strict()
  .refine((body) => body.isDefault === true || body.workspaceIds !== undefined, {
    path: ['workspaceIds'],
    message:
      'Select the workspaces the group targets, or an empty list for a group that targets none',
  })
export const v2UpdatePermissionGroupBodySchema = updatePermissionGroupBodySchema
  .safeExtend({
    config: configPatchSchema
      .describe(
        'Patch of group settings. Omitted keys remain unchanged; each supplied array replaces that entire list.'
      )
      .optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'At least one permission group field is required',
  })
export const v2ListPermissionGroupsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/permission-groups',
  params: v2PermissionGroupOrganizationParamsSchema,
  query: v2ListPermissionGroupsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2PermissionGroupSchema) },
})
export const v2CreatePermissionGroupContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/permission-groups',
  params: v2PermissionGroupOrganizationParamsSchema,
  query: noInputSchema,
  body: v2CreatePermissionGroupBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2PermissionGroupSchema), status: 201 },
})
export const v2GetPermissionGroupContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/permission-groups/[groupId]',
  params: v2PermissionGroupParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2PermissionGroupSchema) },
})
export const v2UpdatePermissionGroupContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v2/organizations/[organizationId]/permission-groups/[groupId]',
  params: v2PermissionGroupParamsSchema,
  query: noInputSchema,
  body: v2UpdatePermissionGroupBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2PermissionGroupSchema) },
})
export const v2DeletePermissionGroupContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v2/organizations/[organizationId]/permission-groups/[groupId]',
  params: v2PermissionGroupParamsSchema,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z
        .object({
          id: z.string().describe('Deleted permission group identifier.'),
          deleted: z.literal(true).describe('Whether the group was permanently deleted.'),
        })
        .meta({
          id: 'V2PermissionGroupDeletion',
          title: 'Permission group deletion',
          description: 'Acknowledges permanent group deletion.',
        })
    ),
  },
})
