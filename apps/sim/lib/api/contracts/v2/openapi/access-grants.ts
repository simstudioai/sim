import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  v2AddAccessGrantMembersContract,
  v2CreateAccessGrantContract,
  v2DeleteAccessGrantContract,
  v2GetAccessGrantContract,
  v2GetMemberEffectiveAccessContract,
  v2ListAccessGrantsContract,
  v2ListAccessItemHoldersContract,
  v2RemoveAccessGrantMemberContract,
  v2UpdateAccessGrantContract,
  v2UpdateAccessGrantMemberContract,
} from '@/lib/api/contracts/v2/access-grants'
import {
  documentedSchema,
  FULL_SET_LIST,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'

const TIMESTAMP = '2026-06-01T09:00:00.000Z'
const ITEMS = [
  { key: 'feature:hideApiKeysTab', includedForKey: null, parentKeys: [] },
  { key: 'api:search', includedForKey: null, parentKeys: [] },
]
const GRANT = {
  id: 'grant-123',
  organizationId: 'org-123',
  name: 'API key creators',
  reason: 'Build integrations against the Sim API',
  audience: 'people' as const,
  endsAt: null,
  createdBy: 'admin-123',
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
  items: ITEMS,
  appliesEverywhere: true,
  personalUserId: null,
  workspaceIds: [],
  memberCount: 1,
  directoryGroup: null,
}
const GRANT_DETAIL = {
  ...GRANT,
  members: [
    {
      userId: 'user-123',
      name: 'Example Member',
      email: 'member@example.com',
      endsAt: null,
      addedBy: 'admin-123',
      createdAt: TIMESTAMP,
    },
  ],
  requestedBy: [],
}
const AUTHORITY = (scope: 'read' | 'write') =>
  `Requires organization Admin or owner access and active Access Control, or an organization API key with \`access-grants:${scope}\`. ${WORKSPACE_API_KEY_DENIED}`
const RULE =
  'Each item lifts a setting the governing permission group marks as requestable; a setting the group withholds from requests, directly or through a prerequisite, stays withheld. A grant for people applies only to current organization members acting for themselves, until it or their own end date passes; automated runs such as schedules, webhooks and public API calls never use it. A grant for workspaces applies to everyone working in them and to every run there, until it ends.'
const PARAMS = 'Organization and grant identifiers.'

export const accessGrantOpenApiRoutes = [
  defineOpenApiRoute(
    v2ListAccessGrantsContract,
    {
      applicationOperation: accessGrantOperations.list,
      operationId: 'listAccessGrants',
      summary: 'List access grants',
      description: `List the organization's shared access grants, oldest first, with their items, workspaces, and how many people each names. Pass \`personalUserId\` to list one member's personal grants instead, which approving their requests made. ${FULL_SET_LIST} ${AUTHORITY('read')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Every access grant of the organization.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListAccessGrantsContract.params,
        'ListAccessGrantsParams',
        'Organization parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListAccessGrantsContract.query,
        'ListAccessGrantsQuery',
        'Access grant list query',
        'Optionally, the member whose personal grants to list.'
      ),
      response: documentedSchema(
        v2ListAccessGrantsContract.response.schema,
        'ListAccessGrantsResponse',
        'List access grants response',
        'Every access grant of the organization.',
        [{ data: [GRANT], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateAccessGrantContract,
    {
      applicationOperation: accessGrantOperations.create,
      operationId: 'createAccessGrant',
      summary: 'Create access grant',
      description: `Give named members, and optionally a directory group, items on top of the permission group that governs them, everywhere or in chosen workspaces. Set \`appliesEverywhere\` to true, or name its \`workspaceIds\`. Set \`audience\` to \`workspaces\` to give the items to the \`workspaceIds\` themselves instead of to people. Organization-wide items such as Search API need \`appliesEverywhere\`, so a grant for workspaces cannot hold them. Prerequisites of each item are added as items of their own. ${RULE} ${AUTHORITY('write')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The created grant.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2CreateAccessGrantContract.params,
        'CreateAccessGrantParams',
        'Organization parameters',
        'Organization identifier.'
      ),
      query: v2CreateAccessGrantContract.query,
      body: documentedSchema(
        v2CreateAccessGrantContract.body,
        'CreateAccessGrantRequest',
        'Create access grant request',
        'Name, reason, whom it is for, items, places, people, and end dates.',
        [
          {
            name: 'API key creators',
            reason: 'Build integrations against the Sim API',
            items: ['feature:hideApiKeysTab', 'api:search'],
            appliesEverywhere: true,
            members: [{ userId: 'user-123' }],
          },
          {
            name: 'Reporting schedules',
            reason: 'Nightly reports run on a schedule',
            audience: 'workspaces',
            items: ['integration:schedule'],
            workspaceIds: ['workspace-123'],
          },
        ]
      ),
      response: documentedSchema(
        v2CreateAccessGrantContract.response.schema,
        'CreateAccessGrantResponse',
        'Create access grant response',
        'The created grant.',
        [{ data: GRANT_DETAIL }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetAccessGrantContract,
    {
      applicationOperation: accessGrantOperations.read,
      operationId: 'getAccessGrant',
      summary: 'Get access grant',
      description: `Get an access grant with the people it names. ${AUTHORITY('read')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The grant.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2GetAccessGrantContract.params,
        'GetAccessGrantParams',
        'Access grant parameters',
        PARAMS
      ),
      query: v2GetAccessGrantContract.query,
      response: documentedSchema(
        v2GetAccessGrantContract.response.schema,
        'GetAccessGrantResponse',
        'Get access grant response',
        'The grant.',
        [{ data: GRANT_DETAIL }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateAccessGrantContract,
    {
      applicationOperation: accessGrantOperations.update,
      operationId: 'updateAccessGrant',
      summary: 'Update access grant',
      description: `Update an access grant. Omitted fields remain unchanged; supplied \`items\` and \`workspaceIds\` replace their lists, \`appliesEverywhere: true\` replaces the workspaces, and changes apply at the next request or run. Whom the grant is for cannot change. ${RULE} ${AUTHORITY('write')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The updated grant.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2UpdateAccessGrantContract.params,
        'UpdateAccessGrantParams',
        'Access grant parameters',
        PARAMS
      ),
      query: v2UpdateAccessGrantContract.query,
      body: documentedSchema(
        v2UpdateAccessGrantContract.body,
        'UpdateAccessGrantRequest',
        'Update access grant request',
        'Grant fields to change; supplied lists replace their contents.',
        [{ workspaceIds: ['workspace-123'] }]
      ),
      response: documentedSchema(
        v2UpdateAccessGrantContract.response.schema,
        'UpdateAccessGrantResponse',
        'Update access grant response',
        'The updated grant.',
        [{ data: GRANT_DETAIL }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteAccessGrantContract,
    {
      applicationOperation: accessGrantOperations.delete,
      operationId: 'deleteAccessGrant',
      summary: 'Delete access grant',
      description: `Permanently delete an access grant. What it gave stops at the next request or run; personal API keys created under it keep existing and are checked against the permission group where they are used. ${AUTHORITY('write')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Acknowledgement that the grant was deleted.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2DeleteAccessGrantContract.params,
        'DeleteAccessGrantParams',
        'Access grant parameters',
        PARAMS
      ),
      query: v2DeleteAccessGrantContract.query,
      response: documentedSchema(
        v2DeleteAccessGrantContract.response.schema,
        'DeleteAccessGrantResponse',
        'Delete access grant response',
        'Acknowledgement that the grant was deleted.',
        [{ data: { id: 'grant-123', deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2AddAccessGrantMembersContract,
    {
      applicationOperation: accessGrantOperations.addMembers,
      operationId: 'addAccessGrantMembers',
      summary: 'Add access grant members',
      description: `Name organization members on an access grant for people, each until an optional end date. Someone already on the grant is left as they are; change their end date with Update access grant member. ${AUTHORITY('write')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The grant, and the people the call named.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2AddAccessGrantMembersContract.params,
        'AddAccessGrantMembersParams',
        'Access grant parameters',
        PARAMS
      ),
      query: v2AddAccessGrantMembersContract.query,
      body: documentedSchema(
        v2AddAccessGrantMembersContract.body,
        'AddAccessGrantMembersRequest',
        'Add access grant members request',
        'Organization members to name, with optional end dates.',
        [{ members: [{ userId: 'user-123', endsAt: '2027-01-31T00:00:00.000Z' }] }]
      ),
      response: documentedSchema(
        v2AddAccessGrantMembersContract.response.schema,
        'AddAccessGrantMembersResponse',
        'Add access grant members response',
        'The grant, and the people the call named.',
        [{ data: { grant: GRANT_DETAIL, addedUserIds: ['user-123'] } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateAccessGrantMemberContract,
    {
      applicationOperation: accessGrantOperations.updateMember,
      operationId: 'updateAccessGrantMember',
      summary: 'Update access grant member',
      description: `Change when a person's access through an access grant ends, or remove the end with null. ${AUTHORITY('write')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The grant.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2UpdateAccessGrantMemberContract.params,
        'UpdateAccessGrantMemberParams',
        'Access grant member parameters',
        'Organization, grant, and user identifiers.'
      ),
      query: v2UpdateAccessGrantMemberContract.query,
      body: documentedSchema(
        v2UpdateAccessGrantMemberContract.body,
        'UpdateAccessGrantMemberRequest',
        'Update access grant member request',
        'The person’s new end date, or null for none.',
        [{ endsAt: '2027-01-31T00:00:00.000Z' }]
      ),
      response: documentedSchema(
        v2UpdateAccessGrantMemberContract.response.schema,
        'UpdateAccessGrantMemberResponse',
        'Update access grant member response',
        'The grant.',
        [{ data: GRANT_DETAIL }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2RemoveAccessGrantMemberContract,
    {
      applicationOperation: accessGrantOperations.removeMember,
      operationId: 'removeAccessGrantMember',
      summary: 'Remove access grant member',
      description: `Take a person off an access grant; they lose what it gave at their next request. Directory group members are removed in the directory. ${AUTHORITY('write')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The grant.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2RemoveAccessGrantMemberContract.params,
        'RemoveAccessGrantMemberParams',
        'Access grant member parameters',
        'Organization, grant, and user identifiers.'
      ),
      query: v2RemoveAccessGrantMemberContract.query,
      response: documentedSchema(
        v2RemoveAccessGrantMemberContract.response.schema,
        'RemoveAccessGrantMemberResponse',
        'Remove access grant member response',
        'The grant.',
        [{ data: GRANT_DETAIL }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListAccessItemHoldersContract,
    {
      applicationOperation: accessGrantOperations.listItemHolders,
      operationId: 'listAccessItemHolders',
      summary: 'List access item holders',
      description: `Who has an item at a place, and why: the state each permission group that decides it there gives it, and every live grant holding it that applies there, with its people, or its workspaces for a grant for workspaces. Omit \`workspaceId\` for access outside any workspace. ${AUTHORITY('read')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The groups and grants that decide the item.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListAccessItemHoldersContract.params,
        'ListAccessItemHoldersParams',
        'Organization parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListAccessItemHoldersContract.query,
        'ListAccessItemHoldersQuery',
        'Access item holders query',
        'The item and, optionally, the workspace.'
      ),
      response: documentedSchema(
        v2ListAccessItemHoldersContract.response.schema,
        'ListAccessItemHoldersResponse',
        'List access item holders response',
        'The groups and grants that decide the item.',
        [
          {
            data: {
              item: 'api:search',
              groups: [
                {
                  permissionGroupId: 'group-123',
                  groupName: 'Basic Access',
                  isDefaultGroup: true,
                  state: 'requestable',
                },
              ],
              grants: [
                {
                  grantId: 'grant-123',
                  grantName: 'API key creators',
                  reason: 'Build integrations against the Sim API',
                  endsAt: null,
                  audience: 'people',
                  appliesEverywhere: true,
                  workspaceIds: [],
                  includedForKey: null,
                  memberCount: 1,
                  members: [
                    {
                      userId: 'user-123',
                      name: 'Example Member',
                      email: 'member@example.com',
                      endsAt: null,
                    },
                  ],
                  directoryGroup: null,
                },
              ],
              personalGrantsTruncated: false,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetMemberEffectiveAccessContract,
    {
      applicationOperation: accessGrantOperations.readEffectiveAccess,
      operationId: 'getMemberEffectiveAccess',
      summary: 'Get member effective access',
      description: `Every setting an organization member has, and what decided it: the permission group that governs them, or each grant that changed it, with the grant's reason and end date. Pass \`workspaceId\` for a workspace; omit it for access outside any workspace. ${AUTHORITY('read')}`,
      tags: ['Access Grants'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The member’s settings and what decided each.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetMemberEffectiveAccessContract.params,
        'GetMemberEffectiveAccessParams',
        'Organization member parameters',
        'Organization and user identifiers.'
      ),
      query: documentedSchema(
        v2GetMemberEffectiveAccessContract.query,
        'GetMemberEffectiveAccessQuery',
        'Member effective access query',
        'The workspace to read access in; omit for outside any workspace.'
      ),
      response: documentedSchema(
        v2GetMemberEffectiveAccessContract.response.schema,
        'GetMemberEffectiveAccessResponse',
        'Get member effective access response',
        'The member’s settings and what decided each.',
        [
          {
            data: {
              userId: 'user-123',
              member: { name: 'Ada Lovelace', email: 'ada@example.com' },
              workspaceId: null,
              group: {
                permissionGroupId: 'group-123',
                groupName: 'Basic Access',
                isDefaultGroup: true,
              },
              settings: [
                {
                  key: 'allowSearchApi',
                  value: true,
                  source: 'grant',
                  grants: [
                    {
                      grantId: 'grant-123',
                      grantName: 'API key creators',
                      reason: 'Build integrations against the Sim API',
                      endsAt: null,
                      itemKeys: ['api:search'],
                    },
                  ],
                },
              ],
              grants: [
                {
                  grantId: 'grant-123',
                  grantName: 'API key creators',
                  reason: 'Build integrations against the Sim API',
                  endsAt: null,
                  personal: false,
                  audience: 'people',
                  items: [{ key: 'api:search', outcome: 'lifted' }],
                },
              ],
            },
          },
        ]
      ),
    }
  ),
]
