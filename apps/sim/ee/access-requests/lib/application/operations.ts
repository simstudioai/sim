import type {
  DelegatedPrincipal,
  OrganizationApiKeyPrincipal,
  OrganizationDelegatedPrincipal,
  Principal,
} from '@sim/auth/principal'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'

/**
 * Chat acting for the requester joins the direct callers on the workspace routes, and Chat acting
 * for an organization administrator joins them on review. An organization API key files requests
 * for members and reviews them, within its scopes.
 */
export type AccessRequestPrincipal =
  | Extract<Principal, { kind: 'session' | 'personal_api_key' | 'oauth_access_token' }>
  | (DelegatedPrincipal & { serviceId: 'copilot' })
  | (OrganizationDelegatedPrincipal & { serviceId: 'copilot' })
  | OrganizationApiKeyPrincipal

export const ACCESS_REQUEST_DELEGATION_AUDIENCE = 'sim:settings'

const DIRECT_CALLERS = ['session', 'personal_api_key', 'oauth_access_token'] as const

/** Review admits Chat acting for an organization administrator, under the settings audience. */
const CHAT_REVIEW_POLICY = {
  delegationAudience: ACCESS_REQUEST_DELEGATION_AUDIENCE,
  delegatedServices: ['copilot'],
  contentDelivery: 'none',
} as const

/**
 * Who an operation serves: `member` a member's own requests; `filing` the same, for operations an
 * organization owner, admin, or key may also run for a member; `review` the organization's queue;
 * `admin` its request settings.
 */
type AccessRequestAudience = 'member' | 'filing' | 'review' | 'admin'

const ORGANIZATION_API_KEY_SCOPES = {
  filing: 'access-requests:create',
  review: 'access-requests:review',
} as const

function defineAccessRequestOperation(
  id: string,
  oauthScope: 'api:read' | 'api:write',
  audience: AccessRequestAudience = 'member'
) {
  const admin = audience === 'review' || audience === 'admin'
  const organizationApiKeyScope =
    audience === 'filing' || audience === 'review' ? ORGANIZATION_API_KEY_SCOPES[audience] : null
  const organizationOperation = defineOrganizationOperation({
    id,
    oauthScope,
    minimumRole: admin ? 'admin' : 'member',
    principalKinds: [
      ...DIRECT_CALLERS,
      ...(audience === 'review' ? (['organization_delegated'] as const) : []),
      ...(organizationApiKeyScope ? (['organization_api_key'] as const) : []),
    ],
    ...(audience === 'review' ? CHAT_REVIEW_POLICY : {}),
    ...(organizationApiKeyScope ? { organizationApiKeyScope } : {}),
    /**
     * permission-group-exempt: reviewing and requesting withheld access must remain reachable.
     */
    capability: 'none',
  })
  return Object.freeze({
    ...defineAccessRequestWorkspaceOperation(id, oauthScope, audience),
    organizationOperation,
    admin,
  })
}

/**
 * A member's own requests admit Chat delegated by that member through a workspace. Review is
 * organization-scoped, so Chat reaches it only through an organization conversation; request
 * settings stay with direct callers. Each audience's organization API key is admitted here as
 * well as on the organization operation, since routes admit callers through this one.
 */
function defineAccessRequestWorkspaceOperation(
  id: string,
  oauthScope: 'api:read' | 'api:write',
  audience: AccessRequestAudience
) {
  switch (audience) {
    case 'member':
      return defineWorkspaceOperation({
        id,
        oauthScope,
        minimumRole: 'read',
        workspaceApiKey: 'deny',
        principalKinds: [...DIRECT_CALLERS, 'delegated'],
        delegatedServices: ['copilot'],
        /**
         * permission-group-exempt: requests never grant a withheld capability without administrator review.
         */
        capability: 'none',
        contentDelivery: 'none',
      })
    case 'filing':
      return defineWorkspaceOperation({
        id,
        oauthScope,
        minimumRole: 'read',
        workspaceApiKey: 'deny',
        principalKinds: [...DIRECT_CALLERS, 'delegated', 'organization_api_key'],
        delegatedServices: ['copilot'],
        organizationApiKeyScope: ORGANIZATION_API_KEY_SCOPES.filing,
        /**
         * permission-group-exempt: requests never grant a withheld capability without administrator review.
         */
        capability: 'none',
        contentDelivery: 'none',
      })
    case 'review':
      return defineWorkspaceOperation({
        id,
        oauthScope,
        minimumRole: 'read',
        workspaceApiKey: 'deny',
        principalKinds: [...DIRECT_CALLERS, 'organization_api_key'],
        organizationApiKeyScope: ORGANIZATION_API_KEY_SCOPES.review,
        /**
         * permission-group-exempt: requests never grant a withheld capability without administrator review.
         */
        capability: 'none',
      })
    case 'admin':
      return defineWorkspaceOperation({
        id,
        oauthScope,
        minimumRole: 'read',
        workspaceApiKey: 'deny',
        principalKinds: [...DIRECT_CALLERS],
        /**
         * permission-group-exempt: requests never grant a withheld capability without administrator review.
         */
        capability: 'none',
      })
  }
}

export const accessRequestOperations = {
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  discover: defineAccessRequestOperation('access_requests.discover', 'api:read', 'filing'),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  listMine: defineAccessRequestOperation('access_requests.list_mine', 'api:read'),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  create: defineAccessRequestOperation('access_requests.create', 'api:write', 'filing'),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  cancel: defineAccessRequestOperation('access_requests.cancel', 'api:write'),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  listOrganization: defineAccessRequestOperation(
    'access_requests.list_organization',
    'api:read',
    'review'
  ),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  preview: defineAccessRequestOperation('access_requests.preview', 'api:read', 'review'),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  resolve: defineAccessRequestOperation('access_requests.resolve', 'api:write', 'review'),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  getSettings: defineAccessRequestOperation('access_requests.get_settings', 'api:read', 'admin'),
  /**
   * permission-group-exempt: requesting and reviewing access must remain reachable when the requested capability is denied.
   */
  updateSettings: defineAccessRequestOperation(
    'access_requests.update_settings',
    'api:write',
    'admin'
  ),
} as const

export type AccessRequestOperation = ReturnType<typeof defineAccessRequestOperation>

/**
 * Discovering or filing for a member other than the caller, or recording a filer's request
 * context, exercises the organization's authority over its members: an owner or admin, or a key
 * with `access-requests:create`. The routed operation still authorizes the caller; this one adds
 * that authority. Read-scoped, since discovering for a member is a read and `create` already holds
 * filing to `api:write`.
 *
 * permission-group-exempt: filing for a member is organization administration; the member's own policy decides what is requestable.
 */
export const fileForMemberOperation = defineOrganizationOperation({
  id: 'access_requests.file_for_member',
  oauthScope: 'api:read',
  minimumRole: 'admin',
  principalKinds: [...DIRECT_CALLERS, 'organization_api_key'],
  organizationApiKeyScope: ORGANIZATION_API_KEY_SCOPES.filing,
  capability: 'none',
})
