import { describe, expect, it, vi } from 'vitest'

vi.mock('@/connectors/registry', () => {
  const icon = () => null
  return {
    CONNECTOR_META_REGISTRY: {
      mintlify: { id: 'mintlify', name: 'Mintlify', auth: { mode: 'apiKey' }, icon },
      unreviewed: {
        id: 'unreviewed',
        name: 'Unreviewed',
        auth: { mode: 'oauth', provider: 'jira' },
        permissionScopedListing: { capFieldIds: [] },
        mirrorsSourceAcls: true,
        configFields: [],
        icon,
      },
      jsm: {
        id: 'jsm',
        name: 'Jira Service Management',
        auth: { mode: 'oauth', provider: 'jira' },
        configFields: [],
        icon,
      },
      jira: {
        id: 'jira',
        search: true,
        name: 'Jira',
        auth: { mode: 'oauth', provider: 'jira' },
        permissionScopedListing: { capFieldIds: ['maxIssues'] },
        configFields: [{ id: 'domain', required: true }],
        icon,
      },
      google_drive: {
        id: 'google_drive',
        search: true,
        name: 'Google Drive',
        auth: { mode: 'oauth', provider: 'google-drive' },
        permissionScopedListing: { capFieldIds: ['maxFiles'] },
        configFields: [{ id: 'maxFiles', required: false }],
        icon,
      },
      gmail: {
        id: 'gmail',
        name: 'Gmail',
        auth: { mode: 'oauth', provider: 'google-email' },
        configFields: [],
        icon,
      },
      unknown: {
        id: 'unknown',
        name: 'Unknown',
        auth: { mode: 'oauth', provider: 'not-a-service' },
        configFields: [],
        icon,
      },
      salesforce: {
        id: 'salesforce',
        name: 'Salesforce',
        auth: { mode: 'oauth', provider: 'salesforce' },
        configFields: [],
        icon,
      },
    },
  }
})

vi.mock('@/lib/oauth', () => {
  const services = {
    jira: { providerId: 'jira', name: 'Jira', icon: () => null },
    'google-drive': { providerId: 'google-drive', name: 'Google Drive', icon: () => null },
    gmail: { providerId: 'google-email', name: 'Gmail', icon: () => null },
    confluence: { providerId: 'confluence', name: 'Confluence', icon: () => null },
    slack: { providerId: 'slack', name: 'Slack', icon: () => null },
    'github-repositories': { providerId: 'github-repositories', name: 'GitHub', icon: () => null },
    salesforce: {
      providerId: 'salesforce',
      name: 'Salesforce',
      icon: () => null,
      additionalProviderIds: ['salesforce-sandbox'],
    },
  }
  return {
    getServiceConfigByServiceId: (serviceId: string) =>
      services[serviceId as keyof typeof services] ?? null,
    getServiceConfigByProviderId: (providerId: string) =>
      Object.values(services).find((service) => service.providerId === providerId) ?? null,
    getCanonicalScopesForProvider: (providerId: string) => [`${providerId}:read`],
  }
})

vi.mock('@/lib/integrations/credential-display', () => ({
  getIntegrationsForCredentialProvider: (providerId: string) =>
    providerId === 'jira'
      ? [{ type: 'jira' }]
      : providerId === 'slack'
        ? [{ type: 'slack_v2' }]
        : [],
}))

vi.mock('@/lib/credential-groups/providers', () => ({
  findCredentialGroupProviderFromProviderId: (providerId: string) =>
    [
      'google-drive',
      'confluence',
      'slack',
      'jira',
      'google-email',
      'salesforce',
      'github-repositories',
    ].includes(providerId)
      ? providerId
      : null,
}))

import {
  canConnectPersonally,
  getConnectorAccessAvailability,
  SEARCH_CONNECTORS,
} from '@/lib/knowledge/connectors/search-connectors'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import type { ConnectorMeta } from '@/connectors/types'

describe('canConnectPersonally', () => {
  it('requires explicit Search opt-in independently of connector ACL capabilities', () => {
    expect(canConnectPersonally(CONNECTOR_META_REGISTRY.unreviewed)).toBe(false)
    expect(SEARCH_CONNECTORS.some((source) => source.type === 'unreviewed')).toBe(false)
  })
})

const ready = {
  isIntegrationAvailabilityReady: true,
  oauthServiceAvailability: new Map([
    ['google-drive', true],
    ['confluence', true],
    ['jira', true],
    ['github-repositories', true],
  ]),
}

describe('getConnectorAccessAvailability', () => {
  const enabled = { ...ready, memberAccessAvailable: true, mirroredAccessAvailable: true }
  const drive: ConnectorMeta = {
    id: 'google_drive',
    name: 'Google Drive',
    description: '',
    version: '1.0.0',
    icon: () => null,
    auth: { mode: 'oauth', provider: 'google-drive' },
    configFields: [],
    mirrorsSourceAcls: true,
    permissionScopedListing: { capFieldIds: [] },
  }
  const confluence: ConnectorMeta = {
    ...drive,
    id: 'confluence',
    name: 'Confluence',
    auth: { mode: 'oauth', provider: 'confluence' },
    requiresMemberIdentity: true,
  }

  it('refuses Confluence central setup on a service-account-only deployment', () => {
    expect(
      getConnectorAccessAvailability(
        confluence,
        new Map([['confluence', { state: 'limited', oauthAvailable: false }]]),
        { ...enabled, oauthServiceAvailability: new Map([['confluence', false]]) }
      )
    ).toEqual({ admin: false, members: false })
  })

  it('refuses Confluence central setup when managed identity features are disabled', () => {
    expect(
      getConnectorAccessAvailability(confluence, new Map(), {
        ...enabled,
        memberAccessAvailable: false,
      })
    ).toEqual({ admin: false, members: false })
  })
})
