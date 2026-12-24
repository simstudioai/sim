import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

/**
 * Grants are organization administration: owners and admins directly, Chat acting for one in an
 * organization conversation, or an organization API key with an access-grants scope. The
 * access-requests review scope does not reach these; it gives one requester a grant only by
 * approving their request.
 */
function defineAccessGrantOperation<const Id extends string>(id: Id, access: 'read' | 'write') {
  return defineOrganizationOperation({
    id,
    oauthScope: access === 'read' ? 'api:read' : 'api:write',
    minimumRole: 'admin',
    principalKinds: [
      'session',
      'personal_api_key',
      'oauth_access_token',
      'organization_delegated',
      'organization_api_key',
    ],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    contentDelivery: 'none',
    organizationApiKeyScope: access === 'read' ? 'access-grants:read' : 'access-grants:write',
    /**
     * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
     */
    capability: 'none',
  })
}

export const accessGrantOperations = {
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  list: defineAccessGrantOperation('access_grants.list', 'read'),
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  read: defineAccessGrantOperation('access_grants.read', 'read'),
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  create: defineAccessGrantOperation('access_grants.create', 'write'),
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  update: defineAccessGrantOperation('access_grants.update', 'write'),
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  delete: defineAccessGrantOperation('access_grants.delete', 'write'),
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  addMembers: defineAccessGrantOperation('access_grants.members.add', 'write'),
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  updateMember: defineAccessGrantOperation('access_grants.members.update', 'write'),
  /**
   * permission-group-exempt: Organization admins manage Access Control itself; no group capability governs its configuration.
   */
  removeMember: defineAccessGrantOperation('access_grants.members.remove', 'write'),
  /**
   * permission-group-exempt: Organization admins read Access Control itself; no group capability governs its configuration.
   */
  readEffectiveAccess: defineAccessGrantOperation('access_grants.effective_access', 'read'),
  /**
   * permission-group-exempt: Organization admins read Access Control itself; no group capability governs its configuration.
   */
  listItemHolders: defineAccessGrantOperation('access_grants.item_holders', 'read'),
} as const
