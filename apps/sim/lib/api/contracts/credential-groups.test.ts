import { describe, expect, it } from 'vitest'
import {
  createCredentialGroupMcpConnectorBodySchema,
  credentialGroupOAuthCallbackQuerySchema,
} from '@/lib/api/contracts/credential-groups'
import { MANAGED_MCP_CONNECTORS } from '@/lib/credential-groups/managed-mcp-connectors'

describe('credential group contracts', () => {
  it.each(
    Object.values(MANAGED_MCP_CONNECTORS)
      .filter((connector) => 'url' in connector)
      .map((connector) => connector.id)
  )('lets the catalog add %s by ID without accepting an endpoint override', (connectorId) => {
    const body = { connectorId }
    expect(createCredentialGroupMcpConnectorBodySchema.parse(body)).toEqual(body)
    const override = { ...body, url: 'https://other.example.com/mcp' }
    expect(createCredentialGroupMcpConnectorBodySchema.safeParse(override).success).toBe(false)
  })

  it('accepts an Atlassian-sized authorization code', () => {
    const parsed = credentialGroupOAuthCallbackQuerySchema.safeParse({
      state: `cg_${'a'.repeat(36)}`,
      code: 'a'.repeat(4096),
    })

    expect(parsed.success).toBe(true)
  })

  it.each([
    ['only its URL', {}, true],
    ['a whole OAuth client', { oauthClientId: 'client', oauthClientSecret: 'secret' }, true],
    ['a client ID alone', { oauthClientId: 'client' }, false],
    ['a client secret alone', { oauthClientSecret: 'secret' }, false],
  ])('sets up Glean with %s: %o is %s', (_name, client, isValid) => {
    const parsed = createCredentialGroupMcpConnectorBodySchema.safeParse({
      connectorId: 'glean',
      url: 'https://fixture-be.glean.com/mcp/default',
      ...client,
    })

    expect(parsed.success).toBe(isValid)
  })
})
