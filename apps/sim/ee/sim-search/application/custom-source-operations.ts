import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { knowledgeDelegationPolicy } from '@/lib/knowledge/application/authorization'

/** Settings, the organization API and Mothership acting for an admin run the same operations. */
const CUSTOM_SOURCE_CALLERS = {
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_delegated'],
  delegationAudience: knowledgeDelegationPolicy.audience,
  delegatedServices: ['copilot'],
} as const

export const customSourceOperations = {
  list: defineOrganizationOperation({
    id: 'custom_search_sources.list',
    oauthScope: 'api:read',
    minimumRole: 'member',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  inspect: defineOrganizationOperation({
    id: 'custom_search_sources.inspect',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  create: defineOrganizationOperation({
    id: 'custom_search_sources.create',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  get: defineOrganizationOperation({
    id: 'custom_search_sources.get',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  update: defineOrganizationOperation({
    id: 'custom_search_sources.update',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  refreshTools: defineOrganizationOperation({
    id: 'custom_search_sources.tools.refresh',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  sortTools: defineOrganizationOperation({
    id: 'custom_search_sources.tools.sort',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  setIcon: defineOrganizationOperation({
    id: 'custom_search_sources.set_icon',
    minimumRole: 'admin',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  setOn: defineOrganizationOperation({
    id: 'custom_search_sources.set_on',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  remove: defineOrganizationOperation({
    id: 'custom_search_sources.remove',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
} as const

export const customSourceSearchOperations = {
  read: defineOrganizationOperation({
    id: 'custom_search_sources.search.read',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
  describeTools: defineOrganizationOperation({
    id: 'custom_search_sources.search.describe_tools',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  callTool: defineOrganizationOperation({
    id: 'custom_search_sources.search.call_tool',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  try: defineOrganizationOperation({
    id: 'custom_search_sources.search.try',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  save: defineOrganizationOperation({
    id: 'custom_search_sources.search.save',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'sourced',
  }),
  remove: defineOrganizationOperation({
    id: 'custom_search_sources.search.remove',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    ...CUSTOM_SOURCE_CALLERS,
    capability: 'integrations.manage',
    contentDelivery: 'none',
  }),
} as const
