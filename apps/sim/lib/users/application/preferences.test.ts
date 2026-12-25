import type { SubjectDelegatedPrincipal } from '@sim/auth/principal'
import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { mothershipAgentUrlMock } from '@sim/testing/mocks/mothership-agent-url.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), isWithheld: vi.fn() }))
vi.mock('@/lib/users/application/preferences-authorization', () => ({
  authorizeAccountPreferences: mocks.authorize,
}))
vi.mock('@/lib/permission-groups/user-scope.server', () => ({
  isCapabilityWithheldForUser: mocks.isWithheld,
}))
vi.mock('@/lib/mothership/server/agent-url', () => mothershipAgentUrlMock)

import {
  delegatedAccountPreferencesSchema,
  updateCurrentUserPreferences,
} from '@/lib/users/application/preferences'

const delegated: SubjectDelegatedPrincipal = {
  kind: 'delegated',
  serviceId: 'copilot',
  userIsActing: true,
  subjectUserId: 'actor',
  workspaceId: 'workspace',
  delegationId: 'call',
  audience: 'sim:settings',
  issuedAt: new Date(),
  expiresAt: new Date(Date.now() + 1000),
  resourceScope: { chatId: 'chat' },
}

describe('account preference mutations', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.authorize.mockResolvedValue('actor')
    mocks.isWithheld.mockResolvedValue(false)
  })
  it.each([
    'superUserModeEnabled',
    'mothershipEnvironment',
    'copilotAutoAllowedTools',
    'lastActiveWorkspaceId',
  ])('keeps %s outside delegated preference input', (field) => {
    expect(delegatedAccountPreferencesSchema.safeParse({ [field]: true }).success).toBe(false)
  })
  it('rejects privileged fields even when called without the tool boundary', async () => {
    await expect(
      updateCurrentUserPreferences.execute({
        principal: delegated,
        input: { superUserModeEnabled: true },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })
  it('leaves existing saved preferences out of the conflict-update patch', async () => {
    await updateCurrentUserPreferences.execute({
      principal: delegated,
      input: { timezone: 'UTC' },
    })
    expect(dbChainMockFns.onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ set: { timezone: 'UTC', updatedAt: expect.any(Date) } })
    )
  })
  it('refuses turning browser telemetry on when the organization turned it off', async () => {
    mocks.isWithheld.mockResolvedValue(true)
    await expect(
      updateCurrentUserPreferences.execute({
        principal: delegated,
        input: { telemetryEnabled: true },
      })
    ).rejects.toMatchObject({ capability: 'telemetry.browser' })
    expect(mocks.isWithheld).toHaveBeenCalledWith(authenticatedPerson('actor'), 'telemetry.browser')
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })
  it('lets a member turn browser telemetry off when the organization turned it off', async () => {
    mocks.isWithheld.mockResolvedValue(true)
    await updateCurrentUserPreferences.execute({
      principal: delegated,
      input: { telemetryEnabled: false },
    })
    expect(dbChainMockFns.onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ set: { telemetryEnabled: false, updatedAt: expect.any(Date) } })
    )
  })
})
