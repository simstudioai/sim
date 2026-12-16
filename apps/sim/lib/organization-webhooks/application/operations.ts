import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

const PRINCIPAL_KINDS = [
  'session',
  'personal_api_key',
  'oauth_access_token',
  'organization_api_key',
] as const

/** Organization owners and admins, and organization keys with `webhooks:manage`. */
export const organizationWebhookOperations = {
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  list: defineOrganizationOperation({
    id: 'organizations.webhooks.list',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:read',
    organizationApiKeyScope: 'webhooks:manage',
  }),
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  read: defineOrganizationOperation({
    id: 'organizations.webhooks.read',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:read',
    organizationApiKeyScope: 'webhooks:manage',
  }),
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  create: defineOrganizationOperation({
    id: 'organizations.webhooks.create',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:write',
    organizationApiKeyScope: 'webhooks:manage',
  }),
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  update: defineOrganizationOperation({
    id: 'organizations.webhooks.update',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:write',
    organizationApiKeyScope: 'webhooks:manage',
  }),
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  delete: defineOrganizationOperation({
    id: 'organizations.webhooks.delete',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:write',
    organizationApiKeyScope: 'webhooks:manage',
  }),
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  rotateSecret: defineOrganizationOperation({
    id: 'organizations.webhooks.rotate_secret',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:write',
    organizationApiKeyScope: 'webhooks:manage',
  }),
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  listDeliveries: defineOrganizationOperation({
    id: 'organizations.webhooks.deliveries.list',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:read',
    organizationApiKeyScope: 'webhooks:manage',
  }),
  // permission-group-exempt: organization administrators manage the organization's own integrations, outside any workspace group.
  redeliver: defineOrganizationOperation({
    id: 'organizations.webhooks.deliveries.redeliver',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: PRINCIPAL_KINDS,
    oauthScope: 'api:write',
    organizationApiKeyScope: 'webhooks:manage',
  }),
} as const
