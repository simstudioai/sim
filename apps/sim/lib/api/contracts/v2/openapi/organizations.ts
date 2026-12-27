import { customSearchSourceOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/custom-search-sources'
import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import { v2AskOrganizationAssistantContract } from '@/lib/api/contracts/v2/organization-assistant'
import { v2SearchOrganizationContract } from '@/lib/api/contracts/v2/organization-search'
import {
  v2CreateOrganizationInvitationContract,
  v2CreateOrganizationWorkspaceContract,
  v2GetOrganizationContract,
  v2GetOrganizationInvitationContract,
  v2GetSearchSourcePermissionsContract,
  v2ListOrganizationInvitationsContract,
  v2ListOrganizationInvitationWorkspacesContract,
  v2ListOrganizationMembersContract,
  v2ListOrganizationsContract,
  v2ListOrganizationWorkspacesContract,
  v2RemoveOrganizationMemberContract,
  v2ReplaceSearchSourcePermissionsContract,
  v2ResendOrganizationInvitationContract,
  v2RevokeOrganizationInvitationContract,
  v2UpdateOrganizationMemberContract,
} from '@/lib/api/contracts/v2/organizations'
import {
  v2CreateSearchSourceContract,
  v2DeleteSearchSourceContract,
  v2GetSearchSourceContract,
  v2GetSearchSourceDiscoveryContract,
  v2ListSearchSourcesContract,
  v2PrepareSearchSourcesContract,
  v2StartSearchSourceDiscoveryContract,
  v2UpdateSearchSourceContract,
} from '@/lib/api/contracts/v2/search-sources'
import {
  v2CompleteSourcePermissionImportContract,
  v2CreateSourcePermissionImportContract,
  v2PutSourcePermissionImportPartContract,
} from '@/lib/api/contracts/v2/source-permission-imports'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { invitationOperations } from '@/lib/invitations/application/operations'
import {
  knowledgeOperations,
  organizationForms,
  searchSourceOperations,
  searchSourcePermissionOperations,
} from '@/lib/knowledge/application/operations'
import { organizationOperations } from '@/lib/organizations/application/operations'

const TIMESTAMP = '2026-06-01T09:00:00.000Z'

const searchSourcePermissionParams = documentedSchema(
  v2GetSearchSourcePermissionsContract.params,
  'SearchSourcePermissionParams',
  'Search source permission parameters',
  'Organization and Search source identifiers.'
)
const searchSourcePermissionResponse = documentedSchema(
  v2GetSearchSourcePermissionsContract.response.schema,
  'SearchSourcePermissionResponse',
  'Search source permission response',
  'Current revision of the source permission grants.',
  [{ data: { revision: 3 } }]
)

export const organizationOpenApiRoutes = [
  ...customSearchSourceOpenApiRoutes,
  defineOpenApiRoute(
    v2GetSearchSourceDiscoveryContract,
    {
      applicationOperation: searchSourceOperations.readDiscovery,
      operationId: 'getSearchSourceDiscovery',
      summary: 'Get Search source discovery',
      description:
        'Check progress with the same administrator credential. A ready listing expires after ten minutes.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Current discovery status.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2GetSearchSourceDiscoveryContract.params,
        'GetSearchSourceDiscoveryParams',
        'Get Search source discovery parameters',
        'Organization and discovery identifiers.'
      ),
      query: v2GetSearchSourceDiscoveryContract.query,

      response: documentedSchema(
        v2GetSearchSourceDiscoveryContract.response.schema,
        'GetSearchSourceDiscoveryResponse',
        'Get Search source discovery response',
        'Discovery progress without project names or credentials.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2StartSearchSourceDiscoveryContract,
    {
      applicationOperation: searchSourceOperations.startDiscovery,
      operationId: 'startSearchSourceDiscovery',
      summary: 'Start Search source discovery',
      description:
        'List GitLab group projects in the background before saving settings or replacing permissions. Supply the source and pinned revision for uploads. Start again with the import ID after uploading all parts. Single projects return ready immediately. Requires organization Admin access.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Current discovery status.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2StartSearchSourceDiscoveryContract.params,
        'StartSearchSourceDiscoveryParams',
        'Start Search source discovery parameters',
        'Organization and discovery identifiers.'
      ),
      query: v2StartSearchSourceDiscoveryContract.query,
      body: documentedSchema(
        v2StartSearchSourceDiscoveryContract.body,
        'StartSearchSourceDiscoveryBody',
        'Source discovery input',
        'Settings or existing source and revision.'
      ),
      response: documentedSchema(
        v2StartSearchSourceDiscoveryContract.response.schema,
        'StartSearchSourceDiscoveryResponse',
        'Start Search source discovery response',
        'Discovery progress without project names or credentials.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListOrganizationsContract,
    {
      applicationOperation: organizationOperations.list,
      operationId: 'listOrganizations',
      summary: 'List organizations',
      description: `List organizations the acting user belongs to. Organizations that disallow the calling credential are omitted. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'A page of organizations and the acting user’s role in each.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      query: documentedSchema(
        v2ListOrganizationsContract.query,
        'ListOrganizationsQuery',
        'List organizations query',
        'Filtering and pagination controls.'
      ),
      response: documentedSchema(
        v2ListOrganizationsContract.response.schema,
        'ListOrganizationsResponse',
        'List organizations response',
        'A page of organizations and the acting user’s role in each.',
        [
          {
            data: [
              {
                id: 'org-123',
                name: 'Example Organization',
                slug: 'example',
                logo: null,
                role: 'admin',
                createdAt: TIMESTAMP,
              },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationContract,
    {
      applicationOperation: organizationOperations.read,
      operationId: 'getOrganization',
      summary: 'Get organization',
      description: `Get organization metadata and the acting user’s organization role. Requires organization membership. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Organization metadata and the acting user’s role.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationContract.params,
        'GetOrganizationParams',
        'Get organization parameters',
        'Organization identifier.'
      ),
      query: v2GetOrganizationContract.query,
      response: documentedSchema(
        v2GetOrganizationContract.response.schema,
        'GetOrganizationResponse',
        'Get organization response',
        'Organization metadata and the acting user’s role.',
        [
          {
            data: {
              id: 'org-123',
              name: 'Example Organization',
              slug: 'example',
              logo: null,
              role: 'admin',
              createdAt: TIMESTAMP,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListOrganizationWorkspacesContract,
    {
      applicationOperation: organizationOperations.listWorkspaces,
      operationId: 'listOrganizationWorkspaces',
      summary: 'List organization workspaces',
      description: `List the organization's workspaces that are not deleted: team workspaces, workspaces it created, and each member's member workspace, including retired ones whose member left. Filter by \`kind\`, \`status\`, or \`memberUserId\`, or search by workspace name or member name or email to find a member's workspace. Requires organization Admin access; does not require Access Control. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'A page of workspaces owned by the organization.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListOrganizationWorkspacesContract.params,
        'ListOrganizationWorkspacesParams',
        'List organization workspaces parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListOrganizationWorkspacesContract.query,
        'ListOrganizationWorkspacesQuery',
        'List organization workspaces query',
        'Filtering and pagination controls.'
      ),
      response: documentedSchema(
        v2ListOrganizationWorkspacesContract.response.schema,
        'ListOrganizationWorkspacesResponse',
        'List organization workspaces response',
        'A page of workspaces owned by the organization.',
        [
          {
            data: [
              {
                id: 'workspace-123',
                name: 'Engineering',
                kind: 'team',
                retiredAt: null,
                member: null,
              },
              {
                id: 'workspace-456',
                name: "Ada's Workspace",
                kind: 'member',
                retiredAt: null,
                member: { userId: 'user-123', name: 'Ada Lovelace', email: 'ada@example.com' },
              },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateOrganizationWorkspaceContract,
    {
      applicationOperation: organizationOperations.createWorkspace,
      operationId: 'createOrganizationWorkspace',
      summary: 'Create organization workspace',
      description: `Create a team workspace for the organization, owned by one of its members, who gets admin access to it. Optionally name a permission group to govern it (Enterprise plan; the default group cannot be named). Optionally set its monthly credit budget with \`creditLimit\` (hosted deployments only); an organization API key also needs \`usage-limits:write\` to send it. The workspace, its owner's access, its group, its budget and the audit record are created together. The organization's own workspace-creation restriction does not apply, and only organization owners and Admins can delete the workspace. Pass \`context.externalRef\` to make the call safe to repeat: the same reference with the same body returns the workspace already created, as it is now, with \`200\`; a different body, or a reference whose workspace was deleted, returns \`409\`. Requires organization Admin access, or an organization API key with \`workspaces:create\`, and a Team or Enterprise plan. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description:
          'The workspace: `201` when created, `200` when the call repeated an earlier one with the same `context.externalRef`.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2CreateOrganizationWorkspaceContract.params,
        'CreateOrganizationWorkspaceParams',
        'Create organization workspace parameters',
        'Organization identifier.'
      ),
      query: v2CreateOrganizationWorkspaceContract.query,
      body: documentedSchema(
        v2CreateOrganizationWorkspaceContract.body,
        'CreateOrganizationWorkspaceBody',
        'Create organization workspace body',
        'Workspace name, owner, optional permission group and credit budget, and the request it fulfils.',
        [
          {
            name: 'Finance analytics',
            ownerUserId: 'user-123',
            permissionGroupId: 'group-123',
            creditLimit: 50000,
            context: {
              externalRef: 'REQ-4821',
              reason: 'Quarter-end reporting workflows',
              approvedBy: 'jane.doe@example.com',
              evidence: ['https://example.com/requests/4821'],
            },
          },
        ]
      ),
      response: documentedSchema(
        v2CreateOrganizationWorkspaceContract.response.schema,
        'CreateOrganizationWorkspaceResponse',
        'Create organization workspace response',
        'The created workspace.',
        [
          {
            data: {
              id: 'workspace-123',
              name: 'Finance analytics',
              ownerUserId: 'user-123',
              permissionGroupId: 'group-123',
              externalRef: 'REQ-4821',
              createdAt: TIMESTAMP,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListOrganizationMembersContract,
    {
      applicationOperation: organizationOperations.listMembers,
      operationId: 'listOrganizationMembers',
      summary: 'List organization members',
      description: `List organization members by name or email. Ordinary members must have access to the member directory; organization administrators retain access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'A page of organization members and their organization roles.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListOrganizationMembersContract.params,
        'ListOrganizationMembersParams',
        'List organization members parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListOrganizationMembersContract.query,
        'ListOrganizationMembersQuery',
        'List organization members query',
        'Filtering and pagination controls.'
      ),
      response: documentedSchema(
        v2ListOrganizationMembersContract.response.schema,
        'ListOrganizationMembersResponse',
        'List organization members response',
        'A page of organization members and their organization roles.',
        [
          {
            data: [
              {
                userId: 'user-123',
                name: 'Example Member',
                email: 'member@example.com',
                role: 'member',
                seatClass: 'platform',
                joinedAt: TIMESTAMP,
              },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateOrganizationMemberContract,
    {
      applicationOperation: organizationOperations.updateMember,
      operationId: 'updateOrganizationMember',
      summary: 'Update organization member',
      description: `Change a member’s organization role, seat class, or both together. Requires organization Admin access. The owner, and the role of a member managed by an identity provider, cannot be changed here. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The updated member.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2UpdateOrganizationMemberContract.params,
        'UpdateOrganizationMemberParams',
        'Update organization member parameters',
        'Organization and resource identifiers.'
      ),
      query: v2UpdateOrganizationMemberContract.query,
      body: documentedSchema(
        v2UpdateOrganizationMemberContract.body,
        'UpdateOrganizationMemberBody',
        'Update organization member body',
        'Organization role or seat class to change; at least one is required.',
        [{ role: 'admin' }]
      ),
      response: documentedSchema(
        v2UpdateOrganizationMemberContract.response.schema,
        'UpdateOrganizationMemberResponse',
        'Update organization member response',
        'The updated member.',
        [
          {
            data: {
              userId: 'user-123',
              name: 'Example Member',
              email: 'member@example.com',
              role: 'admin',
              seatClass: 'platform',
              joinedAt: TIMESTAMP,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2RemoveOrganizationMemberContract,
    {
      applicationOperation: organizationOperations.removeMember,
      operationId: 'removeOrganizationMember',
      summary: 'Remove organization member',
      description: `Remove a member and revoke their access to organization workspaces. Administrators may remove members; members may remove themselves. The organization owner cannot be removed. Owned organization resources are reassigned and the departing member’s sessions end. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'Acknowledgement that organization access was removed.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2RemoveOrganizationMemberContract.params,
        'RemoveOrganizationMemberParams',
        'Remove organization member parameters',
        'Organization and resource identifiers.'
      ),
      query: v2RemoveOrganizationMemberContract.query,
      response: documentedSchema(
        v2RemoveOrganizationMemberContract.response.schema,
        'RemoveOrganizationMemberResponse',
        'Remove organization member response',
        'Acknowledgement that organization access was removed.',
        [{ data: { userId: 'user-123', deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListOrganizationInvitationsContract,
    {
      applicationOperation: organizationOperations.listInvitations,
      operationId: 'listOrganizationInvitations',
      summary: 'List organization invitations',
      description: `List invitations owned by the organization, including invitations with workspace grants. Requires organization Admin access. Expired invitations are reported without modifying them. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'A page of invitations, including their current status.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListOrganizationInvitationsContract.params,
        'ListOrganizationInvitationsParams',
        'List organization invitations parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListOrganizationInvitationsContract.query,
        'ListOrganizationInvitationsQuery',
        'List organization invitations query',
        'Filtering and pagination controls.'
      ),
      response: documentedSchema(
        v2ListOrganizationInvitationsContract.response.schema,
        'ListOrganizationInvitationsResponse',
        'List organization invitations response',
        'A page of invitations, including their current status.',
        [
          {
            data: [
              {
                id: 'invitation-123',
                organizationId: 'org-123',
                email: 'member@example.com',
                role: 'member',
                seatClass: 'platform',
                kind: 'organization',
                membershipIntent: 'internal',
                status: 'pending',
                createdAt: TIMESTAMP,
                expiresAt: '2026-06-08T09:00:00.000Z',
              },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateOrganizationInvitationContract,
    {
      applicationOperation: organizationOperations.createInvitation,
      operationId: 'createOrganizationInvitation',
      summary: 'Create organization invitation',
      description: `Email an invitation to join the organization as a member or Admin. Requires organization Admin access and invitations enabled; an eligible plan is required when billing is enabled, and an available seat unless the invitee joins Search-only. It grants no workspace-specific permissions. Existing organization membership or an unexpired pending invitation for the email returns \`409\`. Use Resend organization invitation to send a pending invitation again. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The pending organization invitation.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2CreateOrganizationInvitationContract.params,
        'CreateOrganizationInvitationParams',
        'Create organization invitation parameters',
        'Organization identifier.'
      ),
      query: v2CreateOrganizationInvitationContract.query,
      body: documentedSchema(
        v2CreateOrganizationInvitationContract.body,
        'CreateOrganizationInvitationBody',
        'Create organization invitation body',
        'Invitee email and organization role to offer.',
        [{ email: 'member@example.com', role: 'member' }]
      ),
      response: documentedSchema(
        v2CreateOrganizationInvitationContract.response.schema,
        'CreateOrganizationInvitationResponse',
        'Create organization invitation response',
        'The pending organization invitation.',
        [
          {
            data: {
              id: 'invitation-123',
              organizationId: 'org-123',
              email: 'member@example.com',
              role: 'member',
              seatClass: 'platform',
              kind: 'organization',
              membershipIntent: 'internal',
              status: 'pending',
              createdAt: TIMESTAMP,
              expiresAt: '2026-06-08T09:00:00.000Z',
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationInvitationContract,
    {
      applicationOperation: organizationOperations.readInvitation,
      operationId: 'getOrganizationInvitation',
      summary: 'Get organization invitation',
      description: `Get an invitation owned by the organization. Requires organization Admin access. Use List organization invitation workspaces to inspect its workspace grants. The response excludes the acceptance token. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Invitation metadata without its acceptance token.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationInvitationContract.params,
        'GetOrganizationInvitationParams',
        'Get organization invitation parameters',
        'Organization and resource identifiers.'
      ),
      query: v2GetOrganizationInvitationContract.query,
      response: documentedSchema(
        v2GetOrganizationInvitationContract.response.schema,
        'GetOrganizationInvitationResponse',
        'Get organization invitation response',
        'Invitation metadata without its acceptance token.',
        [
          {
            data: {
              id: 'invitation-123',
              organizationId: 'org-123',
              email: 'member@example.com',
              role: 'member',
              seatClass: 'platform',
              kind: 'organization',
              membershipIntent: 'internal',
              status: 'pending',
              createdAt: TIMESTAMP,
              expiresAt: '2026-06-08T09:00:00.000Z',
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListOrganizationInvitationWorkspacesContract,
    {
      applicationOperation: organizationOperations.listInvitationWorkspaces,
      operationId: 'listOrganizationInvitationWorkspaces',
      summary: 'List organization invitation workspaces',
      description: `List workspace grants attached to an invitation of any status. Includes archived workspaces still owned by the organization; workspaces moved to another organization are omitted. Requires organization Admin access. These grants describe the invitation, not the invitee's current access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'A page of workspace grants attached to the invitation.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListOrganizationInvitationWorkspacesContract.params,
        'ListOrganizationInvitationWorkspacesParams',
        'List organization invitation workspaces parameters',
        'Organization and invitation identifiers.'
      ),
      query: documentedSchema(
        v2ListOrganizationInvitationWorkspacesContract.query,
        'ListOrganizationInvitationWorkspacesQuery',
        'List organization invitation workspaces query',
        'Filtering, sorting, and pagination controls.'
      ),
      response: documentedSchema(
        v2ListOrganizationInvitationWorkspacesContract.response.schema,
        'ListOrganizationInvitationWorkspacesResponse',
        'List organization invitation workspaces response',
        'Workspace grants retained on an invitation.',
        [
          {
            data: [
              { id: 'workspace-123', name: 'Engineering', permission: 'write', archivedAt: null },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ResendOrganizationInvitationContract,
    {
      applicationOperation: invitationOperations.resend,
      operationId: 'resendOrganizationInvitation',
      summary: 'Resend organization invitation',
      description: `Email an unexpired pending invitation again, renew its expiry, and replace its previous acceptance link. Requires organization Admin access and current invitation eligibility. Retrying sends another email; inspect the invitation after a delivery failure before retrying. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The pending invitation with its renewed expiry.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ResendOrganizationInvitationContract.params,
        'ResendOrganizationInvitationParams',
        'Resend organization invitation parameters',
        'Organization and resource identifiers.'
      ),
      query: v2ResendOrganizationInvitationContract.query,
      body: documentedSchema(
        v2ResendOrganizationInvitationContract.body,
        'ResendOrganizationInvitationBody',
        'Resend organization invitation body',
        'An empty JSON object; the pending invitation supplies the recipient and role.',
        [{}]
      ),
      response: documentedSchema(
        v2ResendOrganizationInvitationContract.response.schema,
        'ResendOrganizationInvitationResponse',
        'Resend organization invitation response',
        'The pending invitation with its renewed expiry.',
        [
          {
            data: {
              id: 'invitation-123',
              organizationId: 'org-123',
              email: 'member@example.com',
              role: 'member',
              seatClass: 'platform',
              kind: 'organization',
              membershipIntent: 'internal',
              status: 'pending',
              createdAt: TIMESTAMP,
              expiresAt: '2026-06-08T09:00:00.000Z',
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2RevokeOrganizationInvitationContract,
    {
      applicationOperation: invitationOperations.revoke,
      operationId: 'revokeOrganizationInvitation',
      summary: 'Revoke organization invitation',
      description: `Cancel an unexpired pending invitation and all its workspace grants so it can no longer be accepted. Requires organization Admin access. This does not remove a person who already accepted; use Remove organization member for that. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'Acknowledgement that the pending invitation was cancelled.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2RevokeOrganizationInvitationContract.params,
        'RevokeOrganizationInvitationParams',
        'Revoke organization invitation parameters',
        'Organization and resource identifiers.'
      ),
      query: v2RevokeOrganizationInvitationContract.query,
      response: documentedSchema(
        v2RevokeOrganizationInvitationContract.response.schema,
        'RevokeOrganizationInvitationResponse',
        'Revoke organization invitation response',
        'Acknowledgement that the pending invitation was cancelled.',
        [{ data: { id: 'invitation-123', status: 'cancelled' } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetSearchSourcePermissionsContract,
    {
      applicationOperation: searchSourcePermissionOperations.read,
      operationId: 'getSearchSourcePermissions',
      summary: 'Get Search source permission revision',
      description: `Read the permission revision for a Search source that accepts externally managed grants. Requires organization Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The current permission revision.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: searchSourcePermissionParams,
      query: v2GetSearchSourcePermissionsContract.query,
      response: searchSourcePermissionResponse,
    }
  ),
  defineOpenApiRoute(
    v2ReplaceSearchSourcePermissionsContract,
    {
      applicationOperation: searchSourcePermissionOperations.replace,
      operationId: 'replaceSearchSourcePermissions',
      summary: 'Replace Search source permissions',
      description: `Replace the complete permission grants for one Search source. Requires organization Admin access. Supply the current revision and the grants for the configured provider. A stale revision returns 409. GitLab CSV mode accepts both files together, up to 8 MiB and 500,000 data rows each, within a 10 MiB limit for the complete JSON-encoded request. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The new permission revision.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: searchSourcePermissionParams,
      query: v2ReplaceSearchSourcePermissionsContract.query,
      body: documentedSchema(
        v2ReplaceSearchSourcePermissionsContract.body,
        'ReplaceSearchSourcePermissionsBody',
        'Search source permission grants',
        'The expected revision and complete replacement grants for the provider.',
        [
          {
            expectedRevision: 2,
            permissions: {
              provider: 'gitlab',
              userMapping: {
                filename: 'users.csv',
                content: 'user_id,email\n42,reader@example.com\n',
              },
              projectPermissions: {
                filename: 'projects.csv',
                content: 'project_path,user_id\nteam/project,42\n',
              },
            },
          },
        ]
      ),
      response: searchSourcePermissionResponse,
    }
  ),

  defineOpenApiRoute(
    v2CreateSourcePermissionImportContract,
    {
      applicationOperation: searchSourcePermissionOperations.replace,
      operationId: 'createSourcePermissionImport',
      summary: 'Create source permission import',
      description:
        'Stage a complete permission snapshot without changing active access. Upload numbered CSV parts, then complete the import within 24 hours using the same credential. Requires organization Admin access. Existing inline uploads remain supported.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Permission import result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2CreateSourcePermissionImportContract.params,
        'CreateSourcePermissionImportParams',
        'Create source permission import parameters',
        'Organization, source and import identifiers.'
      ),
      query: v2CreateSourcePermissionImportContract.query,
      body: documentedSchema(
        v2CreateSourcePermissionImportContract.body,
        'CreateSourcePermissionImportBody',
        'Create source permission import',
        'Permission import input.'
      ),
      response: documentedSchema(
        v2CreateSourcePermissionImportContract.response.schema,
        'CreateSourcePermissionImportResponse',
        'Create source permission import response',
        'Permission import result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2PutSourcePermissionImportPartContract,
    {
      applicationOperation: searchSourcePermissionOperations.replace,
      operationId: 'putSourcePermissionImportPart',
      summary: 'Upload source permission import part',
      description:
        'Upload one CSV part in order, with all user-mapping parts before project-permission parts. Each part supports 5,000 data rows and 1 MiB of UTF-8 content. An identical retry is safe; changed or out-of-order parts conflict.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Permission import result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2PutSourcePermissionImportPartContract.params,
        'PutSourcePermissionImportParams',
        'Upload source permission import part parameters',
        'Organization, source and import identifiers.'
      ),
      query: v2PutSourcePermissionImportPartContract.query,
      body: documentedSchema(
        v2PutSourcePermissionImportPartContract.body,
        'PutSourcePermissionImportBody',
        'Upload source permission import part',
        'Permission import input.'
      ),
      response: documentedSchema(
        v2PutSourcePermissionImportPartContract.response.schema,
        'PutSourcePermissionImportResponse',
        'Upload source permission import part response',
        'Permission import result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2CompleteSourcePermissionImportContract,
    {
      applicationOperation: searchSourcePermissionOperations.replace,
      operationId: 'completeSourcePermissionImport',
      summary: 'Complete source permission import',
      description:
        'Validate and activate a complete permission snapshot atomically. The source revision must still match the revision pinned before export. Incomplete, expired, or invalid imports preserve current access. Retrying a completed import returns its committed revision.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Permission import result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2CompleteSourcePermissionImportContract.params,
        'CompleteSourcePermissionImportParams',
        'Complete source permission import parameters',
        'Organization, source and import identifiers.'
      ),
      query: v2CompleteSourcePermissionImportContract.query,
      body: documentedSchema(
        v2CompleteSourcePermissionImportContract.body,
        'CompleteSourcePermissionImportBody',
        'Complete source permission import',
        'Permission import input.'
      ),
      response: documentedSchema(
        v2CompleteSourcePermissionImportContract.response.schema,
        'CompleteSourcePermissionImportResponse',
        'Complete source permission import response',
        'Permission import result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2PrepareSearchSourcesContract,
    {
      applicationOperation: knowledgeOperations.prepareSearchSource,
      operationId: 'prepareSearchSources',
      summary: 'Prepare Search sources',
      description:
        'Idempotently initialize shared Search configuration before creating a source. Does not create a connector or change existing sources. Organization admin required.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Source operation result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2PrepareSearchSourcesContract.params,
        'PrepareSearchSourcesParams',
        'Prepare Search sources parameters',
        'Organization and source identifiers.'
      ),
      query: v2PrepareSearchSourcesContract.query,
      body: documentedSchema(
        v2PrepareSearchSourcesContract.body,
        'PrepareSearchSourcesBody',
        'Prepare Search sources input',
        'Source configuration.'
      ),
      response: documentedSchema(
        v2PrepareSearchSourcesContract.response.schema,
        'PrepareSearchSourcesResponse',
        'Prepare Search sources response',
        'Source operation result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListSearchSourcesContract,
    {
      applicationOperation: searchSourceOperations.list,
      operationId: 'listSearchSources',
      summary: 'List Search sources',
      description:
        'List source IDs and administrative configuration with cursor pagination. Organization admin required. Credentials and CSV contents are never returned.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Source operation result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2ListSearchSourcesContract.params,
        'ListSearchSourcesParams',
        'List Search sources parameters',
        'Organization and source identifiers.'
      ),
      query: documentedSchema(
        v2ListSearchSourcesContract.query,
        'ListSearchSourcesQuery',
        'List Search sources query',
        'Pagination and ordering.'
      ),
      response: documentedSchema(
        v2ListSearchSourcesContract.response.schema,
        'ListSearchSourcesResponse',
        'List Search sources response',
        'Source operation result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetSearchSourceContract,
    {
      applicationOperation: searchSourceOperations.read,
      operationId: 'getSearchSource',
      summary: 'Get Search source',
      description:
        'Read source configuration and permission revision summaries. Organization admin required.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Source operation result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2GetSearchSourceContract.params,
        'GetSearchSourceParams',
        'Get Search source parameters',
        'Organization and source identifiers.'
      ),
      query: v2GetSearchSourceContract.query,
      response: documentedSchema(
        v2GetSearchSourceContract.response.schema,
        'GetSearchSourceResponse',
        'Get Search source response',
        'Source operation result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2SearchOrganizationContract,
    {
      applicationOperation: organizationForms.search,
      operationId: 'searchOrganization',
      summary: 'Search organization',
      description:
        'Search the sources the caller connected, with their own access to each. A personal API key needs the Search scope, and its owner the Search API permission. Sources share one list of results, and each reports its own status and cursor in `live.accounts`; one failing does not fail the search.',
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'Matching documents.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2SearchOrganizationContract.params,
        'SearchOrganizationParams',
        'Search organization parameters',
        'Organization identifier.'
      ),
      query: v2SearchOrganizationContract.query,
      body: documentedSchema(
        v2SearchOrganizationContract.body,
        'SearchOrganizationBody',
        'Search organization input',
        'What to search for, and the filters that narrow it.',
        [{ query: 'launch checklist', source: 'slack', startDate: '2026-06-01T00:00:00Z' }]
      ),
      response: documentedSchema(
        v2SearchOrganizationContract.response.schema,
        'SearchOrganizationResponse',
        'Search organization response',
        'Matching documents and how each source answered.',
        [
          {
            data: {
              results: [
                {
                  documentId: 'live_8f2c',
                  title: '#launch',
                  citationUrl: 'https://example.slack.com/archives/C01/p1780300800000000',
                  content: 'The launch checklist is ready for review.',
                  connectorType: 'slack',
                  sourceDate: TIMESTAMP,
                },
              ],
              retrieval: { status: 'complete' },
              live: {
                accounts: [{ provider: 'slack', displayName: 'Example', status: 'ok' }],
                guidance: 'Slack supports from:, in:, before:, and after:.',
              },
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2AskOrganizationAssistantContract,
    {
      applicationOperation: organizationForms.chat,
      operationId: 'askOrganizationAssistant',
      summary: 'Ask organization Assistant',
      description:
        'Ask the organization Assistant a question and get a cited answer, from the sources the caller connected. It searches several times, so an answer usually takes 30 to 60 seconds, and at most five minutes. A personal API key needs the Assistant scope, and its owner the Search API permission. With `stream`, the response is `application/x-ndjson`: `heartbeat`, `chunk`, and `reset` events, then one `final` event whose `data` is the object documented here, or one `error` event with a `code`. Answers use credits.',
      tags: ['Organizations'],
      errors: [...RESOURCE_CONFLICT_ERRORS, 'UsageLimitExceeded'],
      success: {
        byStatus: {
          200: {
            description:
              'The answer and its sources, or with `stream` a newline-delimited JSON event stream.',
            headers: RATE_LIMIT_HEADERS,
            additionalContentTypes: ['application/x-ndjson'],
          },
        },
      },
    },
    {
      params: documentedSchema(
        v2AskOrganizationAssistantContract.params,
        'AskOrganizationAssistantParams',
        'Ask organization Assistant parameters',
        'Organization identifier.'
      ),
      query: v2AskOrganizationAssistantContract.query,
      body: documentedSchema(
        v2AskOrganizationAssistantContract.body,
        'AskOrganizationAssistantBody',
        'Ask organization Assistant input',
        'The question, the filters that narrow its sources, and how to answer.',
        [{ query: 'Who owns the launch checklist?', source: 'slack' }]
      ),
      response: documentedSchema(
        v2AskOrganizationAssistantContract.response.schema,
        'AskOrganizationAssistantResponse',
        'Ask organization Assistant response',
        'The answer and its sources.',
        [
          {
            data: {
              content:
                'Dana owns the launch checklist [1](<https://example.slack.com/archives/C01/p1780300800000000>).',
              citations: [
                {
                  id: 'document:live_8f2c',
                  title: '#launch',
                  url: 'https://example.slack.com/archives/C01/p1780300800000000',
                  documentId: 'live_8f2c',
                },
              ],
              chatId: '3f0d2c5e-8a41-4b7e-9c1d-6e2f7a90b134',
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateSearchSourceContract,
    {
      applicationOperation: searchSourceOperations.create,
      operationId: 'createSearchSource',
      summary: 'Create Search source',
      description:
        'Create a source in the prepared organization Search index using the same provider validation as Settings. Use connector-types list for provider configuration. This does not override an explicit integration approval decision. Organization admin required.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Source operation result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2CreateSearchSourceContract.params,
        'CreateSearchSourceParams',
        'Create Search source parameters',
        'Organization and source identifiers.'
      ),
      query: v2CreateSearchSourceContract.query,
      body: documentedSchema(
        v2CreateSearchSourceContract.body,
        'CreateSearchSourceBody',
        'Create Search source input',
        'Source configuration.'
      ),
      response: documentedSchema(
        v2CreateSearchSourceContract.response.schema,
        'CreateSearchSourceResponse',
        'Create Search source response',
        'Source operation result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateSearchSourceContract,
    {
      applicationOperation: searchSourceOperations.update,
      operationId: 'updateSearchSource',
      summary: 'Update Search source',
      description:
        'Update source selection, supported provider credentials, or permission settings; pause or resume a source. Omitted fields are retained. sourceConfig replaces the complete configuration. GitLab token rotation retains saved grants and advances the permission revision; supply permissionConfig with the current expectedRevision for rotation or CSV updates. Organization admin required.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Source operation result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2UpdateSearchSourceContract.params,
        'UpdateSearchSourceParams',
        'Update Search source parameters',
        'Organization and source identifiers.'
      ),
      query: v2UpdateSearchSourceContract.query,
      body: documentedSchema(
        v2UpdateSearchSourceContract.body,
        'UpdateSearchSourceBody',
        'Update Search source input',
        'Source configuration.'
      ),
      response: documentedSchema(
        v2UpdateSearchSourceContract.response.schema,
        'UpdateSearchSourceResponse',
        'Update Search source response',
        'Source operation result.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteSearchSourceContract,
    {
      applicationOperation: searchSourceOperations.delete,
      operationId: 'deleteSearchSource',
      summary: 'Delete Search source',
      description:
        'Remove a source and its associated permission grants. Cleanup is asynchronous. Organization admin required.',
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Source operation result.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2DeleteSearchSourceContract.params,
        'DeleteSearchSourceParams',
        'Delete Search source parameters',
        'Organization and source identifiers.'
      ),
      query: v2DeleteSearchSourceContract.query,
      response: documentedSchema(
        v2DeleteSearchSourceContract.response.schema,
        'DeleteSearchSourceResponse',
        'Delete Search source response',
        'Source operation result.'
      ),
    }
  ),
] as const
