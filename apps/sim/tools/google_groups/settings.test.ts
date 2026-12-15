import { auditMock } from '@sim/testing/mocks/audit.mock'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { credentialsManagedOauthMock } from '@sim/testing/mocks/credentials-managed-oauth.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockAuthorizeCredentialUseForAuth } = vi.hoisted(() => ({
  mockAuthorizeCredentialUseForAuth: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/auth/credential-access', () => ({
  authorizeCredentialUseForAuth: mockAuthorizeCredentialUseForAuth,
}))
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/lib/credentials/managed-oauth', () => credentialsManagedOauthMock)
vi.unmock('@/lib/oauth/utils')

import { resolveCredentialAccessToken } from '@/lib/oauth/token-resolution'
import { getSettingsTool } from '@/tools/google_groups/get_settings'
import { updateSettingsTool } from '@/tools/google_groups/update_settings'
import { getToolMetadata } from '@/tools/metadata'

const mockGetToolMetadata = vi.mocked(getToolMetadata)
const {
  mockGetCredential,
  mockRefreshTokenIfNeeded,
  mockResolveOAuthAccountId,
  mockResolveServiceAccountToken,
} = authOAuthUtilsMockFns

/**
 * Sim never requests apps.groups.settings for a signed-in Google Groups account, so a settings
 * call made with one must stop with the service-account instruction instead of reaching Google
 * and coming back as a 403 that tells the user to reconnect.
 */
describe.each([getSettingsTool, updateSettingsTool])('$name credential check', (tool) => {
  beforeEach(() => {
    mockAuthorizeCredentialUseForAuth.mockResolvedValue({
      ok: true,
      requesterUserId: 'user-1',
      credentialOwnerUserId: 'owner-1',
    })
    mockGetToolMetadata.mockReturnValue(tool)
    mockRefreshTokenIfNeeded.mockResolvedValue({ accessToken: 'oauth-token' })
    mockResolveServiceAccountToken.mockResolvedValue({ accessToken: 'service-token' })
  })

  const resolve = () =>
    resolveCredentialAccessToken({
      requestId: 'groups-settings',
      credentialId: 'credential-1',
      toolId: tool.id,
      userId: 'user-1',
    })

  it('refuses a signed-in Google account with the service-account instruction', async () => {
    mockResolveOAuthAccountId.mockResolvedValue(null)
    mockGetCredential.mockResolvedValue({ providerId: 'google-groups' })

    const result = await resolve()

    expect(result).toMatchObject({ ok: false, status: 400, code: 'CREDENTIAL_TYPE_MISMATCH' })
    expect(!result.ok && result.error).toContain(
      'need a Google service account with domain-wide delegation'
    )
    expect(mockRefreshTokenIfNeeded).not.toHaveBeenCalled()
  })

  it('mints a token for a Google service account', async () => {
    mockResolveOAuthAccountId.mockResolvedValue({
      credentialType: 'service_account',
      credentialId: 'service-account-1',
      providerId: 'google-service-account',
      accountId: '',
      workspaceId: 'workspace-1',
      usedCredentialTable: true,
    })

    expect(await resolve()).toMatchObject({
      ok: true,
      token: { accessToken: 'service-token', credentialType: 'service_account' },
    })
  })
})
