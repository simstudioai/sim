import { pendingCredentialDraft } from '@sim/db/schema'
import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockEncryptQuickBooksOAuthClientConfig } = vi.hoisted(() => ({
  mockEncryptQuickBooksOAuthClientConfig: vi.fn(),
}))

vi.mock('@sim/utils/id', () => idMock)
vi.mock('@/lib/oauth/quickbooks-client-config', () => ({
  encryptQuickBooksOAuthClientConfig: mockEncryptQuickBooksOAuthClientConfig,
}))

import { createConnectDraft } from '@/lib/credentials/connect-draft'

const mockGenerateId = idMockFns.mockGenerateId

describe('createConnectDraft', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockGenerateId.mockReturnValue('new-draft-id')
    mockEncryptQuickBooksOAuthClientConfig.mockResolvedValue('encrypted-client-config')
  })

  it('encrypts QuickBooks app credentials before storing the draft', async () => {
    const expiresAt = new Date('2026-08-13T20:15:00.000Z')
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'new-draft-id', expiresAt }])
    const oauthClientConfig = {
      clientId: 'client-id',
      clientSecret: 'client-secret',
      environment: 'sandbox' as const,
      webhookVerifierToken: 'verifier-token',
    }

    await createConnectDraft({
      userId: 'user-1',
      workspaceId: 'workspace-1',
      providerId: 'quickbooks',
      displayName: 'QuickBooks Sandbox',
      oauthClientConfig,
    })

    expect(mockEncryptQuickBooksOAuthClientConfig).toHaveBeenCalledWith(oauthClientConfig)
    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({
        oauthConfig: 'encrypted-client-config',
      })
    )
    expect(dbChainMockFns.values).not.toHaveBeenCalledWith(
      expect.objectContaining({
        oauthConfig: expect.stringContaining('client-secret'),
      })
    )
  })
})

describe('organization OAuth draft isolation', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockGenerateId.mockReturnValue('new-draft-id')
  })
  it('writes an organization owner and rotates only that organization provider slot', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'new-draft-id', expiresAt: new Date() }])
    await createConnectDraft({
      organizationId: 'org-1',
      userId: 'user-1',
      providerId: 'google-email',
      displayName: 'Org Gmail',
    })
    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1', workspaceId: null })
    )
    const conflict = dbChainMockFns.onConflictDoUpdate.mock.calls[0][0]
    expect(conflict.target).toContain(pendingCredentialDraft.organizationId)
    expect(conflict.target).not.toContain(pendingCredentialDraft.workspaceId)
  })
  it('rejects an ambiguous owner before any write', async () => {
    await expect(
      createConnectDraft({
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        userId: 'user-1',
        providerId: 'google-email',
        displayName: 'Ambiguous',
      })
    ).rejects.toThrow()
    expect(dbChainMockFns.values).not.toHaveBeenCalled()
  })
})
