import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { featureFlagsMock, featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

import {
  decryptCredentialGroupProviderConfiguration,
  encryptCredentialGroupProviderConfiguration,
  getSlackCredentialGroupConfiguration,
} from '@/lib/credential-groups/provider-configuration'

const shared = { flag: featureFlagsMockFns.mockIsFeatureEnabled }

setEnv({
  SLACK_SEARCH_APP_ID: '',
  SLACK_SEARCH_CLIENT_ID: 'environment-client',
  SLACK_SEARCH_CLIENT_SECRET: 'environment-secret',
  SLACK_SEARCH_SIGNING_SECRET: 'environment-signing',
})
setEnvFlags({ isHosted: true })
encryptionMockFns.mockEncryptSecret.mockImplementation(async (value: string) => ({
  encrypted: `encrypted:${value}`,
}))
encryptionMockFns.mockDecryptSecret.mockImplementation(async (value: string) => ({
  decrypted: value.replace(/^encrypted:/, ''),
}))
afterAll(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

const configuration = {
  type: 'credential-group-provider-configuration' as const,
  version: 1 as const,
  slack: {
    source: 'slack_app' as const,
    appId: 'A1',
    teamId: 'T1',
    scopes: ['users:read', 'users:read.email'],
    verifiedAt: '2026-09-09T00:00:00.000Z',
  },
}
beforeEach(() => {
  resetDbChainMock()
  setEnv({ SLACK_SEARCH_APP_ID: '' })
  shared.flag.mockReset().mockResolvedValue(true)
})

describe('organization Slack app references', () => {
  it('stores only an app reference and resolves the current app secret for member OAuth', async () => {
    const encryptedProviderConfiguration =
      await encryptCredentialGroupProviderConfiguration(configuration)
    expect(encryptedProviderConfiguration).not.toContain('clientSecret')
    dbChainMockFns.limit
      .mockResolvedValueOnce([{ encryptedProviderConfiguration }])
      .mockResolvedValueOnce([
        {
          id: 'A1',
          clientId: 'client-1',
          encryptedClientSecret: 'encrypted:current-secret',
          encryptedSigningSecret: 'encrypted:signing',
        },
      ])
    expect(
      await getSlackCredentialGroupConfiguration({
        organizationId: 'org-1',
        credentialGroupId: 'group-1',
      })
    ).toMatchObject({
      appId: 'A1',
      teamId: 'T1',
      clientId: 'client-1',
      clientSecret: 'current-secret',
    })
  })
  it.each([true, false])(
    'resolves shared credentials without a Search bot only for an enabled organization (enabled=%s)',
    async (enabled) => {
      setEnv({ SLACK_SEARCH_APP_ID: 'A1' })
      shared.flag.mockImplementation(
        async (_flag, context) => enabled && context?.orgId === 'org-1'
      )
      dbChainMockFns.limit
        .mockResolvedValueOnce([
          {
            encryptedProviderConfiguration:
              await encryptCredentialGroupProviderConfiguration(configuration),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'A1',
            kind: 'shared',
            organizationId: null,
            clientId: null,
            encryptedClientSecret: null,
            encryptedSigningSecret: null,
          },
        ])
      const result = getSlackCredentialGroupConfiguration({
        organizationId: 'org-1',
        credentialGroupId: 'group-1',
      })
      if (enabled)
        await expect(result).resolves.toMatchObject({
          clientId: 'environment-client',
          clientSecret: 'environment-secret',
          appId: 'A1',
          teamId: 'T1',
        })
      else await expect(result).rejects.toThrow('unavailable')
      expect(dbChainMockFns.limit).toHaveBeenCalledTimes(2)
      expect(shared.flag).toHaveBeenCalledWith('slack-search-shared-app', { orgId: 'org-1' })
    }
  )
  it('keeps using the custom app for personal sources after a different native app is installed', async () => {
    setEnv({ SLACK_SEARCH_APP_ID: 'ANATIVE' })
    dbChainMockFns.limit
      .mockResolvedValueOnce([
        {
          encryptedProviderConfiguration:
            await encryptCredentialGroupProviderConfiguration(configuration),
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'A1',
          kind: 'custom',
          organizationId: 'org-1',
          clientId: 'custom-client',
          encryptedClientSecret: 'encrypted:custom-secret',
          encryptedSigningSecret: 'encrypted:custom-signing',
        },
      ])
    await expect(
      getSlackCredentialGroupConfiguration({
        organizationId: 'org-1',
        credentialGroupId: 'group-1',
      })
    ).resolves.toMatchObject({
      appId: 'A1',
      teamId: 'T1',
      clientId: 'custom-client',
      clientSecret: 'custom-secret',
    })
    expect(dbChainMockFns.limit).toHaveBeenCalledTimes(2)
    expect(shared.flag).not.toHaveBeenCalled()
  })
  it('fails when the referenced app is absent from the owning organization', async () => {
    dbChainMockFns.limit
      .mockResolvedValueOnce([
        {
          encryptedProviderConfiguration:
            await encryptCredentialGroupProviderConfiguration(configuration),
        },
      ])
      .mockResolvedValueOnce([])
    await expect(
      getSlackCredentialGroupConfiguration({
        organizationId: 'other-org',
        credentialGroupId: 'group-1',
      })
    ).rejects.toThrow('configuration is missing')
  })
  it('rejects a reference that also embeds app secrets', async () => {
    await expect(
      decryptCredentialGroupProviderConfiguration(
        `encrypted:${JSON.stringify({ ...configuration, slack: { ...configuration.slack, clientId: 'client-1', clientSecret: 'must-not-be-stored' } })}`
      )
    ).rejects.toMatchObject({
      message: 'Credential Group provider configuration could not be read',
      cause: expect.objectContaining({ message: expect.stringContaining('malformed') }),
    })
  })
  it('keeps legacy configurations readable until their admin adopts the shared app', async () => {
    const legacy = {
      ...configuration,
      slack: {
        appId: 'A1',
        teamId: 'T1',
        scopes: [],
        verifiedAt: '2026-09-09',
        clientId: 'legacy-client',
        clientSecret: 'legacy-secret',
      },
    }
    dbChainMockFns.limit.mockResolvedValueOnce([
      { encryptedProviderConfiguration: await encryptCredentialGroupProviderConfiguration(legacy) },
    ])
    expect(
      await getSlackCredentialGroupConfiguration({
        organizationId: 'org-1',
        credentialGroupId: 'group-1',
      })
    ).toMatchObject({ clientId: 'legacy-client', clientSecret: 'legacy-secret' })
    expect(dbChainMockFns.limit).toHaveBeenCalledOnce()
  })
})
