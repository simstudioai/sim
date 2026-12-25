import { UNATTRIBUTED_TURN_ACTOR_NAME } from '@sim/auth/principal'
import { apiKey, user } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { posthogServerMock, posthogServerMockFns } from '@sim/testing/mocks/posthog-server.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  authorize: vi.fn(),
  availableScopes: vi.fn(),
  display: vi.fn(),
}))
vi.mock('@/lib/users/application/preferences-authorization', () => ({
  authorizeAccountPreferences: hoisted.authorize,
}))
vi.mock('@/lib/api-key/application/personal-key-scopes', () => ({
  listAvailablePersonalKeyScopes: hoisted.availableScopes,
}))
vi.mock('@/lib/workspaces/application/personal-key-workspaces', () => ({
  personalKeysUsableInAnyWorkspace: vi.fn().mockResolvedValue(true),
}))
vi.mock('@/lib/api-key/auth', () => ({ getApiKeyDisplayFormat: hoisted.display }))
vi.mock('@/lib/api-key/orchestration', () => ({ performCreatePersonalApiKey: vi.fn() }))
vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

import {
  listPersonalApiKeys,
  revokePersonalApiKey,
} from '@/lib/api-key/application/personal-api-keys'

const mocks = {
  ...hoisted,
  audit: auditMockFns.mockRecordAudit,
  analytics: posthogServerMockFns.mockCaptureServerEvent,
}

const principal = createSessionPrincipal({ userId: 'actor', sessionId: 'session' })
beforeEach(() => {
  resetDbChainMock()
  mocks.authorize.mockResolvedValue('actor')
  mocks.availableScopes.mockResolvedValue(['api:read', 'api:write'])
  mocks.display.mockResolvedValue('sim_••••abcd')
})
describe('personal API-key settings lifecycle', () => {
  it('returns only masked metadata for the authorized account subject', async () => {
    queueTableRows(apiKey, [
      {
        id: 'key',
        name: 'Personal',
        key: 'private-key',
        access: 'write',
        scopes: null,
        createdAt: new Date(),
        lastUsed: null,
        expiresAt: null,
      },
    ])
    const result = await listPersonalApiKeys.execute({ principal, input: {} })
    expect(result.keys[0]).toMatchObject({ id: 'key', displayKey: 'sim_••••abcd' })
    expect(JSON.stringify(result)).not.toContain('private-key')
    expect(result.keys[0]).not.toHaveProperty('key')
  })
  it('audits only the deleted key', async () => {
    queueTableRows(user, [{ name: 'Actor', email: 'actor@example.com' }])
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'key', name: 'Personal' }])
    await expect(
      revokePersonalApiKey.execute({ principal, input: { keyId: 'key' } })
    ).resolves.toEqual({ success: true })
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'actor', resourceId: 'key', resourceName: 'Personal' })
    )
  })
  it.each([
    [
      'the person whose Chat turn revoked it',
      true,
      { actorId: 'actor', actorName: 'Actor', actorEmail: 'actor@example.com' },
    ],
    [
      'no one for a stand-in turn',
      false,
      { actorId: null, actorName: UNATTRIBUTED_TURN_ACTOR_NAME, actorEmail: undefined },
    ],
  ])('names %s', async (_label, userIsActing, named) => {
    queueTableRows(user, [{ name: 'Actor', email: 'actor@example.com' }])
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'key', name: 'Personal' }])
    await revokePersonalApiKey.execute({
      principal: createDelegatedPrincipal({ subjectUserId: 'actor', userIsActing }),
      input: { keyId: 'key' },
    })
    expect(mocks.audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(named))
  })
  it('conceals absent and foreign keys without audit or analytics', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([])
    await expect(
      revokePersonalApiKey.execute({ principal, input: { keyId: 'foreign' } })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.audit).not.toHaveBeenCalled()
    expect(mocks.analytics).not.toHaveBeenCalled()
  })
})
