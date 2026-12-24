/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import type { SearchIntegrationStatus } from '@/lib/api/contracts/knowledge/search-integrations'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { memberIntegrationEntries } from '@/lib/credential-groups/member-integrations'

function option(id: string, provider: string, requiredScopes: readonly string[] = []) {
  return {
    id,
    provider,
    label: provider,
    required: false,
    status: 'active',
    configurationStatus: 'ready',
    requiredScopes: [...requiredScopes],
  }
}

const account = (index: number, optionId: string, providerId: string) => ({
  credentialId: `credential-${optionId}-${index}`,
  displayName: `account-${index}@example.test`,
  optionId,
  providerId,
  status: 'active',
})

// double-cast-allowed: the fixture holds only the fields this projection reads
const settings = (viewerAccounts: unknown[], viewerMcpAccounts: unknown[] = []) =>
  ({
    credentialGroup: {
      status: 'active',
      options: [option('drive', 'google-drive')],
      mcpServers: [
        { id: 'notion-server', managedConnectorId: 'notion', enabled: true },
        { id: 'lucid-server', managedConnectorId: 'lucid', enabled: true },
        { id: 'hubspot-server', managedConnectorId: 'hubspot', enabled: true },
      ],
    },
    assistantProviders: [],
    availableProviders: ['google-drive'],
    availableMcpConnectors: [],
    viewerAccounts,
    viewerMcpAccounts,
  }) as unknown as OrganizationAccountsSettings

const approved = (connectorType: string, isApproved = true) =>
  ({ connectorType, approved: isApproved, available: true }) as SearchIntegrationStatus

const mcpAccount = (index: number, mcpServerId: string) => ({
  credentialId: `mcp-cg-${mcpServerId}-${index}`,
  displayName: `account-${index}`,
  mcpServerId,
  status: 'active',
})

function entryFor(
  provider: string,
  viewerAccounts: unknown[],
  viewerMcpAccounts: unknown[] = [],
  policies = [approved('google_drive'), approved('notion'), approved('lucid')]
) {
  return memberIntegrationEntries(settings(viewerAccounts, viewerMcpAccounts), policies).find(
    (entry) => entry.provider === provider
  )
}

describe('offering another account', () => {
  it.each(['jama', 'flow'] as const)(
    'keeps %s reconnects available but stops offering another account at the limit',
    (provider) => {
      const providerId = `${provider}-service-account` as const
      const accounts = Array.from({ length: 5 }, (_, index) => ({
        credentialId: `${provider}-${index}`,
        displayName: `account-${index}@example.test`,
        providerId,
        status: 'active' as const,
      }))
      const project = (viewerSavedAccounts: typeof accounts) =>
        memberIntegrationEntries({ ...settings([]), viewerSavedAccounts }, [
          approved(provider),
        ]).find((entry) => entry.provider === provider)

      expect(project(accounts.slice(0, 4))?.connectionTarget).toEqual({
        savedProviderId: providerId,
      })
      const full = project(accounts)
      expect(full?.connectionTarget).toBeUndefined()
      expect(full?.reconnectAccountIds).toEqual(accounts.map((entry) => entry.credentialId))
    }
  )

  it('still offers the provider to a member who has connected one account', () => {
    expect(entryFor('google_drive', [account(1, 'drive', 'google-drive')])).toMatchObject({
      connectionTarget: { optionId: 'drive' },
    })
  })

  it('stops offering it at the per-provider limit', () => {
    const accounts = Array.from({ length: 5 }, (_, index) =>
      account(index, 'drive', 'google-drive')
    )
    expect(entryFor('google_drive', accounts)?.connectionTarget).toBeUndefined()
  })

  it('offers another managed MCP account when the connector can identify accounts', () => {
    expect(entryFor('notion', [], [mcpAccount(1, 'notion-server')])).toMatchObject({
      connectionTarget: { mcpServerId: 'notion-server' },
    })
  })

  it('stops offering a managed MCP account at the limit', () => {
    const accounts = Array.from({ length: 5 }, (_, index) => mcpAccount(index, 'notion-server'))
    expect(entryFor('notion', [], accounts)?.connectionTarget).toBeUndefined()
  })

  it('offers one account for a connector that cannot identify accounts', () => {
    expect(entryFor('lucid', [])?.connectionTarget).toEqual({ mcpServerId: 'lucid-server' })
    expect(entryFor('lucid', [], [mcpAccount(1, 'lucid-server')])?.connectionTarget).toBeUndefined()
  })
})

describe('a source the organization turned off', () => {
  const turnedOff = [approved('notion', false)]

  it('is hidden from a member with no account, even while its server stays linked', () => {
    expect(entryFor('notion', [], [], turnedOff)).toBeUndefined()
  })

  it('stays listed for a member who connected an account, so they can disconnect it', () => {
    expect(entryFor('notion', [], [mcpAccount(1, 'notion-server')], turnedOff)).toMatchObject({
      description: 'Disabled by your organization',
      ready: false,
    })
  })
})

describe('a source limited to people with a grant', () => {
  const connected = [mcpAccount(1, 'notion-server')]
  const limited = (isApproved: boolean) => [
    { ...approved('notion', isApproved), withheld: true } as SearchIntegrationStatus,
  ]

  it.each([
    ['member', false],
    ['admin', true],
  ])('offers a connected %s without one a request, not another account', (_role, isApproved) => {
    expect(entryFor('notion', [], connected, limited(isApproved))).toMatchObject({
      ready: false,
      reconnectAccountIds: [],
      requestableSource: 'notion',
    })
  })

  it('offers no request for a source that is off or that the member can use', () => {
    expect(
      entryFor('notion', [], connected, [approved('notion', false)])?.requestableSource
    ).toBeUndefined()
    expect(entryFor('notion', [], connected)?.requestableSource).toBeUndefined()
  })

  it('offers no request while the connector the source needs is unavailable', () => {
    const entry = entryFor(
      'hubspot',
      [],
      [mcpAccount(1, 'hubspot-server')],
      [{ ...approved('hubspot', false), withheld: true } as SearchIntegrationStatus]
    )
    expect(entry).toMatchObject({ ready: false, description: 'Currently unavailable' })
    expect(entry?.requestableSource).toBeUndefined()
  })
})
