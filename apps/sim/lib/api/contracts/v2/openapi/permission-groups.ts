import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import {
  v2CreatePermissionGroupContract,
  v2DeletePermissionGroupContract,
  v2GetPermissionGroupContract,
  v2ListPermissionGroupsContract,
  v2PermissionGroupConfigSchema,
  v2UpdatePermissionGroupContract,
} from '@/lib/api/contracts/v2/permission-groups'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { permissionGroupOperations } from '@/lib/permission-groups/application/operations'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'

const TIMESTAMP = '2026-06-01T09:00:00.000Z'
const GROUP = {
  id: 'group-123',
  organizationId: 'org-123',
  name: 'Restricted',
  description: null,
  config: v2PermissionGroupConfigSchema.parse(DEFAULT_PERMISSION_GROUP_CONFIG),
  isDefault: false,
  workspaceIds: ['workspace-123'],
  createdBy: 'admin-123',
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
}
const AUTHORITY = `Requires organization Admin or owner access and active Access Control. ${WORKSPACE_API_KEY_DENIED}`

export const permissionGroupOpenApiRoutes = [
  defineOpenApiRoute(
    v2ListPermissionGroupsContract,
    {
      applicationOperation: permissionGroupOperations.list,
      operationId: 'listPermissionGroups',
      summary: 'List permission groups',
      description: `List permission groups in an organization with cursor pagination. ${AUTHORITY}`,
      tags: ['Permission Groups'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'A page of permission groups with resolved settings.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListPermissionGroupsContract.params,
        'ListPermissionGroupsParams',
        'Organization parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListPermissionGroupsContract.query,
        'ListPermissionGroupsQuery',
        'Permission group list query',
        'Pagination and ordering controls.'
      ),
      response: documentedSchema(
        v2ListPermissionGroupsContract.response.schema,
        'ListPermissionGroupsResponse',
        'List permission groups response',
        'A page of permission groups with resolved settings.',
        [{ data: [GROUP], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreatePermissionGroupContract,
    {
      applicationOperation: permissionGroupOperations.create,
      operationId: 'createPermissionGroup',
      summary: 'Create permission group',
      description: `Create a permission group. A non-default group requires a workspaceIds list, which may be empty, and governs everyone in the workspaces it names except organization owners and admins acting for themselves. Creating a default group demotes the previous default to an inactive group until it is assigned workspaces. A workspace another non-default group already lists returns a conflict. ${AUTHORITY}`,
      tags: ['Permission Groups'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The created group, its resolved settings, and workspace scope.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2CreatePermissionGroupContract.params,
        'CreatePermissionGroupParams',
        'Organization parameters',
        'Organization identifier.'
      ),
      query: v2CreatePermissionGroupContract.query,
      body: documentedSchema(
        v2CreatePermissionGroupContract.body,
        'CreatePermissionGroupRequest',
        'Create permission group request',
        'Group name, initial restrictions, and default or workspace-specific scope.',
        [{ name: 'Restricted', workspaceIds: ['workspace-123'] }]
      ),
      response: documentedSchema(
        v2CreatePermissionGroupContract.response.schema,
        'CreatePermissionGroupResponse',
        'Create permission group response',
        'The created group, its resolved settings, and workspace scope.',
        [{ data: GROUP }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetPermissionGroupContract,
    {
      applicationOperation: permissionGroupOperations.read,
      operationId: 'getPermissionGroup',
      summary: 'Get permission group',
      description: `Get a permission group and its resolved settings. ${AUTHORITY}`,
      tags: ['Permission Groups'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The group, its resolved settings, and workspace scope.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetPermissionGroupContract.params,
        'GetPermissionGroupParams',
        'Permission group parameters',
        'Organization and permission-group identifiers.'
      ),
      query: v2GetPermissionGroupContract.query,
      response: documentedSchema(
        v2GetPermissionGroupContract.response.schema,
        'GetPermissionGroupResponse',
        'Get permission group response',
        'The group, its resolved settings, and workspace scope.',
        [{ data: GROUP }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdatePermissionGroupContract,
    {
      applicationOperation: permissionGroupOperations.update,
      operationId: 'updatePermissionGroup',
      summary: 'Update permission group',
      description: `Update a permission group. Omitted fields remain unchanged; config keys are patched and supplied arrays replace their lists. Promoting a group to default demotes the previous default; demoting without workspaceIds leaves it inactive. A workspace another non-default group already lists returns a conflict. ${AUTHORITY}`,
      tags: ['Permission Groups'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The updated group with resolved settings and workspace scope.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2UpdatePermissionGroupContract.params,
        'UpdatePermissionGroupParams',
        'Permission group parameters',
        'Organization and permission-group identifiers.'
      ),
      query: v2UpdatePermissionGroupContract.query,
      body: documentedSchema(
        v2UpdatePermissionGroupContract.body,
        'UpdatePermissionGroupRequest',
        'Update permission group request',
        'Group fields and restriction keys to change; supplied lists replace their contents.',
        [{ description: 'Restricted workspace access' }]
      ),
      response: documentedSchema(
        v2UpdatePermissionGroupContract.response.schema,
        'UpdatePermissionGroupResponse',
        'Update permission group response',
        'The updated group with resolved settings and workspace scope.',
        [{ data: GROUP }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeletePermissionGroupContract,
    {
      applicationOperation: permissionGroupOperations.delete,
      operationId: 'deletePermissionGroup',
      summary: 'Delete permission group',
      description: `Permanently delete a permission group. A non-default group's workspaces then fall back to the organization default group; deleting the default group leaves every workspace no other group lists unrestricted. ${AUTHORITY}`,
      tags: ['Permission Groups'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Acknowledgement that the group was deleted.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2DeletePermissionGroupContract.params,
        'DeletePermissionGroupParams',
        'Permission group parameters',
        'Organization and permission-group identifiers.'
      ),
      query: v2DeletePermissionGroupContract.query,
      response: documentedSchema(
        v2DeletePermissionGroupContract.response.schema,
        'DeletePermissionGroupResponse',
        'Delete permission group response',
        'Acknowledgement that the group was deleted.',
        [{ data: { id: 'group-123', deleted: true } }]
      ),
    }
  ),
] as const
