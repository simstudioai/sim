import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

export const organizationSearchChatOperation = defineOrganizationOperation({
  id: 'knowledge.chat',
  oauthScope: 'search:read',
  personalApiKeyScopes: ['assistant:use'],
  minimumRole: 'member',
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
  capability: 'copilot.use',
})

/**
 * A member reading back their own questions to Sim: in the app, through Search MCP clients under
 * the scope that admits Search, from the organization Assistant under its Search delegation, and
 * from a workflow run as its person.
 */
export const listMyChatHistoryOperation = defineOrganizationOperation({
  id: 'knowledge.chat_history.list',
  oauthScope: 'search:read',
  /** What it lists is the person's chats, answers included, so a Search key does not read it. */
  personalApiKeyScopes: ['assistant:use'],
  minimumRole: 'member',
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_delegated'],
  delegationAudience: 'sim:knowledge',
  delegatedServices: ['copilot', 'executor'],
  contentDelivery: 'none',
  capability: 'copilot.use',
})
