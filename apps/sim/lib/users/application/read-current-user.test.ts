import type { PersonalApiKeyPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { usersQueriesMock, usersQueriesMockFns } from '@sim/testing/mocks/users-queries.mock'
import { describe, expect, it, vi } from 'vitest'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

const { isWithheld } = vi.hoisted(() => ({ isWithheld: vi.fn() }))
vi.mock('@/lib/users/queries', () => usersQueriesMock)
vi.mock('@/lib/permission-groups/user-scope.server', () => ({
  isCapabilityWithheldForUser: isWithheld,
}))

import { ForbiddenOperationError } from '@/lib/core/application'
import {
  getCurrentUserProfileUseCase,
  getCurrentUserSettingsUseCase,
} from '@/lib/users/application/read-current-user'
import { defaultUserSettings } from '@/lib/users/queries'

const mocks = {
  getUserProfile: usersQueriesMockFns.mockGetUserProfile,
  getUserSettings: usersQueriesMockFns.mockGetUserSettings,
}

const personalKey: PersonalApiKeyPrincipal = {
  kind: 'personal_api_key',
  userId: 'user-1',
  keyId: 'key-1',
  access: 'write',
}

describe('current-user reads', () => {
  it('rejects non-session principals before loading account data', async () => {
    await expect(
      getCurrentUserProfileUseCase.execute({ principal: personalKey, input: {} })
    ).rejects.toBeInstanceOf(ForbiddenOperationError)
    await expect(
      getCurrentUserSettingsUseCase.execute({ principal: personalKey, input: {} })
    ).rejects.toBeInstanceOf(ForbiddenOperationError)
    expect(mocks.getUserProfile).not.toHaveBeenCalled()
    expect(mocks.getUserSettings).not.toHaveBeenCalled()
  })

  it.each([
    { withheld: true, stored: true, telemetryEnabled: false },
    { withheld: false, stored: true, telemetryEnabled: true },
    { withheld: false, stored: false, telemetryEnabled: false },
  ])(
    'reports browser telemetry $telemetryEnabled when stored $stored and withheld $withheld',
    async ({ withheld, stored, telemetryEnabled }) => {
      const session: SessionPrincipal = { kind: 'session', userId: 'user-1', sessionId: 's-1' }
      mocks.getUserSettings.mockResolvedValueOnce({
        ...defaultUserSettings,
        telemetryEnabled: stored,
      })
      isWithheld.mockResolvedValueOnce(withheld)
      const settings = await getCurrentUserSettingsUseCase.execute({
        principal: session,
        input: {},
      })
      expect(settings.telemetryEnabled).toBe(telemetryEnabled)
      expect(settings.telemetryManagedByOrganization).toBe(withheld)
      expect(isWithheld).toHaveBeenCalledWith(authenticatedPerson('user-1'), 'telemetry.browser')
    }
  )

  it('still returns settings with browser telemetry off when the policy lookup fails', async () => {
    const session: SessionPrincipal = { kind: 'session', userId: 'user-1', sessionId: 's-1' }
    mocks.getUserSettings.mockResolvedValueOnce({
      ...defaultUserSettings,
      theme: 'dark',
      telemetryEnabled: true,
    })
    isWithheld.mockRejectedValueOnce(new Error('connection reset'))
    await expect(
      getCurrentUserSettingsUseCase.execute({ principal: session, input: {} })
    ).resolves.toMatchObject({
      theme: 'dark',
      telemetryEnabled: false,
      telemetryManagedByOrganization: false,
    })
  })
})
