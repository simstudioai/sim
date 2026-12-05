import { generateKeyPairSync, verify } from 'node:crypto'
import { account, credential } from '@sim/db/schema'
import {
  createDeferred,
  dbChainMockFns,
  flushMicrotasks,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  coalesceLocally: vi.fn(),
  getFreshestSlackChain: vi.fn(),
  getRecentTerminalError: vi.fn(),
  refreshOAuthToken: vi.fn(),
  decryptQuickBooksOAuthClientConfig: vi.fn(),
  withLeaderLock: vi.fn(),
  mintServiceNowToken: vi.fn(),
}))

vi.mock('@/lib/concurrency/singleflight', () => ({
  coalesceLocally: hoisted.coalesceLocally,
}))

vi.mock('@/lib/concurrency/leader-lock', () => ({
  withLeaderLock: hoisted.withLeaderLock,
}))

vi.mock('@/lib/core/security/encryption', () => encryptionMock)
vi.mock('@/lib/credentials/coordinated-client-token', () => ({
  resolveCoordinatedClientToken: async (input: {
    exchange: () => Promise<{ accessToken: string; expiresAt: Date }>
  }) => {
    const exchanged = await input.exchange()
    return { accessToken: exchanged.accessToken, expiresInSeconds: 86_000 }
  },
}))
vi.mock('@/lib/credentials/token-service-accounts/grants/servicenow', () => ({
  mintServiceNowClientCredentialsToken: hoisted.mintServiceNowToken,
}))
vi.mock('@/lib/credentials/workload-identity/issuer', () => ({
  isWorkloadIdentityConfigured: async () => true,
  mintWorkloadIdentityToken: async ({ subject }: { subject: string }) => `sim-oidc|${subject}`,
}))

vi.mock('@/lib/oauth/instagram', () => ({
  isInstagramProvider: vi.fn(() => false),
  shouldProactivelyRefreshInstagramToken: vi.fn(() => false),
}))

vi.mock('@/lib/oauth/microsoft', () => ({
  getMicrosoftRefreshTokenExpiry: vi.fn(),
  isMicrosoftProvider: vi.fn(() => false),
  PROACTIVE_REFRESH_THRESHOLD_DAYS: 7,
}))

vi.mock('@/lib/oauth/oauth', () => ({
  OAUTH_PROVIDERS: {},
  TOKEN_REFRESH_TIMEOUT_MS: 15_000,
}))

vi.mock('@/lib/oauth/refresh.server', () => ({
  refreshOAuthToken: hoisted.refreshOAuthToken,
}))

vi.mock('@/lib/oauth/quickbooks-client-config', () => ({
  decryptQuickBooksOAuthClientConfig: hoisted.decryptQuickBooksOAuthClientConfig,
}))

vi.mock('@/lib/oauth/slack', () => ({
  extractSlackTeamId: (value: string | null | undefined) =>
    value?.match(/^([TE][A-Z0-9]+)-/)?.[1] ?? null,
  fanOutSlackTokenChain: vi.fn(),
  getFreshestSlackChain: hoisted.getFreshestSlackChain,
  hasSlackChainMoved: vi.fn(() => false),
  installationFilter: vi.fn(),
  isSlackProvider: (providerId: string) => providerId === 'slack',
}))

vi.mock('@/lib/oauth/terminal-errors', () => ({
  getRecentTerminalError: hoisted.getRecentTerminalError,
  markCredentialDead: vi.fn(),
}))

vi.mock('@/lib/oauth/refresh-error-codes', () => ({
  isCredentialRevocationError: vi.fn(() => false),
  isTerminalRefreshError: vi.fn(() => false),
}))

import { OutboundRoutingError } from '@/lib/core/network/routing'
import { CredentialRevokedError } from '@/lib/oauth/credential-revoked'
import {
  getCredentialTerminalRefreshError,
  getOAuthToken,
  getServiceAccountToken,
  refreshTokenIfNeeded,
  resolveCredentialTokenBundle,
  resolveServiceAccountToken,
  ServiceAccountTokenError,
} from '@/lib/oauth/credential-service'
import { isInstagramProvider, shouldProactivelyRefreshInstagramToken } from '@/lib/oauth/instagram'
import { isMicrosoftProvider } from '@/lib/oauth/microsoft'
import { getOAuthRefreshCoordinationIdentity } from '@/lib/oauth/refresh-coordination'
import {
  isCredentialRevocationError,
  isTerminalRefreshError,
} from '@/lib/oauth/refresh-error-codes'
import { fanOutSlackTokenChain } from '@/lib/oauth/slack'
import { markCredentialDead } from '@/lib/oauth/terminal-errors'
import { GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID } from '@/lib/oauth/types'

const serviceLogger = getMockLogger('OAuthCredentialService')
const transportLogger = getMockLogger('GoogleServiceAccountTransport')
const mocks = { ...hoisted, decryptSecret: encryptionMockFns.mockDecryptSecret }

beforeEach(() => {
  // Schema mocks carry no table to seal against; credential-revocation.integration.ts covers sealing.
  vi.stubEnv('ENCRYPTION_KEY', '')
})

/** Every call the credential service and its token transport logged at the given levels. */
function loggedCalls(...levels: Array<'info' | 'warn' | 'error'>) {
  return levels.flatMap((level) => [
    ...serviceLogger[level].mock.calls,
    ...transportLogger[level].mock.calls,
  ])
}

const RAW_CREDENTIAL_ID = 'credential-raw-secret-id'
const RAW_ACCOUNT_ID = 'account-raw-secret-id'
const RAW_USER_ID = 'user-raw-secret-id'
const RAW_SLACK_TEAM_ID = 'TSECRET123'
const RAW_PROVIDER_ERROR = 'provider returned raw private failure text'

interface RefreshObservation {
  cacheKey: string
  coalescingKey: string
  lockKey: string
  logs: string
}

async function observeRefresh(
  providerId: 'google' | 'slack',
  privacyMode?: 'selector'
): Promise<RefreshObservation> {
  resetDbChainMock()
  vi.clearAllMocks()
  mocks.getRecentTerminalError.mockResolvedValue(null)
  mocks.coalesceLocally.mockImplementation(async (_key: string, producer: () => Promise<unknown>) =>
    producer()
  )
  mocks.withLeaderLock.mockImplementation(async (options: { onLeader: () => Promise<unknown> }) =>
    options.onLeader()
  )
  mocks.getFreshestSlackChain.mockResolvedValue({
    accessToken: null,
    refreshToken: 'refresh-token',
    accessTokenExpiresAt: new Date(0),
    chainVersion: new Date(0),
  })
  mocks.refreshOAuthToken.mockRejectedValue(new Error(RAW_PROVIDER_ERROR))

  queueTableRows(credential, [
    {
      id: RAW_CREDENTIAL_ID,
      type: 'oauth',
      accountId: RAW_ACCOUNT_ID,
      workspaceId: 'workspace-1',
      providerId: null,
    },
  ])
  queueTableRows(account, [
    {
      id: RAW_ACCOUNT_ID,
      accountId:
        providerId === 'slack'
          ? `${RAW_SLACK_TEAM_ID}-usr_USECRET-connection`
          : 'provider-account-id',
      providerId,
      userId: RAW_USER_ID,
      accessToken: null,
      refreshToken: 'refresh-token',
      accessTokenExpiresAt: new Date(0),
      refreshTokenExpiresAt: null,
      updatedAt: new Date(0),
    },
  ])

  await expect(
    resolveCredentialTokenBundle(
      RAW_CREDENTIAL_ID,
      RAW_USER_ID,
      'selector-execution',
      undefined,
      undefined,
      privacyMode ? { privacyMode } : undefined
    )
  ).resolves.toBeNull()

  return {
    cacheKey: mocks.getRecentTerminalError.mock.calls[0][0],
    coalescingKey: mocks.coalesceLocally.mock.calls[0][0],
    lockKey: mocks.withLeaderLock.mock.calls[0][0].key,
    logs: JSON.stringify(loggedCalls('info', 'warn', 'error')),
  }
}

describe('resolveCredentialTokenBundle selector privacy', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('HMACs OAuth and Slack refresh identities and suppresses raw identifiers and provider errors', async () => {
    for (const providerId of ['google', 'slack'] as const) {
      const observed = await observeRefresh(providerId, 'selector')
      const serializedKeys = JSON.stringify([
        observed.cacheKey,
        observed.coalescingKey,
        observed.lockKey,
      ])

      expect(observed.coalescingKey).toBe(observed.lockKey)
      expect(observed.coalescingKey).toMatch(/^oauth:refresh:[A-Za-z0-9_-]{40,}$/)
      for (const privateValue of [
        RAW_CREDENTIAL_ID,
        RAW_ACCOUNT_ID,
        RAW_USER_ID,
        RAW_SLACK_TEAM_ID,
        RAW_PROVIDER_ERROR,
      ]) {
        expect(serializedKeys).not.toContain(privateValue)
        expect(observed.logs).not.toContain(privateValue)
      }
    }
  })

  it('shares private refresh coordination across privacy modes without changing ordinary diagnostics', async () => {
    const privateGoogle = await observeRefresh('google', 'selector')
    const google = await observeRefresh('google')
    expect(google.cacheKey).toBe(privateGoogle.cacheKey)
    expect(google.coalescingKey).toBe(privateGoogle.coalescingKey)
    expect(google.lockKey).toBe(google.coalescingKey)
    expect(google.coalescingKey).not.toContain(RAW_ACCOUNT_ID)
    expect(google.logs).toContain(RAW_ACCOUNT_ID)
    expect(google.logs).toContain(RAW_USER_ID)
    expect(google.logs).toContain(RAW_PROVIDER_ERROR)

    const privateSlack = await observeRefresh('slack', 'selector')
    const slack = await observeRefresh('slack')
    expect(slack.cacheKey).toBe(privateSlack.cacheKey)
    expect(slack.coalescingKey).toBe(privateSlack.coalescingKey)
    expect(slack.lockKey).toBe(slack.coalescingKey)
    expect(slack.coalescingKey).not.toContain(RAW_SLACK_TEAM_ID)
    expect(slack.logs).toContain(RAW_SLACK_TEAM_ID)
    expect(slack.logs).toContain(RAW_PROVIDER_ERROR)
  })

  it('refreshes QuickBooks with its own encrypted app config and rotates both expirations', async () => {
    const now = new Date('2026-09-04T18:00:00.000Z')
    vi.useFakeTimers()
    vi.setSystemTime(now)
    mocks.getRecentTerminalError.mockResolvedValue(null)
    mocks.coalesceLocally.mockImplementation(
      async (_key: string, producer: () => Promise<unknown>) => producer()
    )
    mocks.withLeaderLock.mockImplementation(async (options: { onLeader: () => Promise<unknown> }) =>
      options.onLeader()
    )
    mocks.decryptQuickBooksOAuthClientConfig.mockResolvedValue({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      environment: 'sandbox',
      webhookVerifierToken: 'verifier-token',
    })
    dbChainMockFns.returning.mockResolvedValue([{ id: RAW_ACCOUNT_ID }])
    mocks.refreshOAuthToken.mockResolvedValue({
      ok: true,
      accessToken: 'new-access-token',
      expiresIn: 3600,
      refreshToken: 'new-refresh-token',
      refreshTokenExpiresIn: 8_726_400,
    })
    queueTableRows(credential, [
      {
        id: 'credential-1',
        type: 'oauth',
        accountId: 'account-1',
        workspaceId: 'workspace-1',
        providerId: null,
      },
    ])
    queueTableRows(account, [
      {
        id: 'account-1',
        accountId:
          'quickbooks:v2:NkYPLLqX2cM-QABxg0vbv71mQS9s_aRP3v7ZKLvnJyo:sandbox:1234567890:dXNlci0x',
        providerId: 'quickbooks',
        userId: 'user-1',
        accessToken: 'expired-access-token',
        refreshToken: 'old-refresh-token',
        accessTokenExpiresAt: new Date(now.getTime() - 1),
        refreshTokenExpiresAt: new Date(now.getTime() + 1000),
        oauthConfig: 'encrypted-client-config',
        updatedAt: new Date(0),
      },
    ])

    await expect(
      resolveCredentialTokenBundle('credential-1', 'user-1', 'request-1')
    ).resolves.toEqual({ accessToken: 'new-access-token' })

    expect(mocks.refreshOAuthToken).toHaveBeenCalledWith('quickbooks', 'old-refresh-token', {
      clientId: 'client-id',
      clientSecret: 'client-secret',
      environment: 'sandbox',
      webhookVerifierToken: 'verifier-token',
    })
    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
        accessTokenExpiresAt: new Date(now.getTime() + 3_600_000),
        refreshTokenExpiresAt: new Date(now.getTime() + 8_726_400_000),
      })
    )
  })
})

describe('non-refreshable OAuth token expiry', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it.each([
    { label: 'expired', expiresAt: new Date(0), usable: false },
    { label: 'unexpired', expiresAt: new Date('2100-01-01'), usable: true },
    { label: 'non-expiring', expiresAt: null, usable: true },
  ])(
    'handles a $label token consistently across credential entry points',
    async ({ expiresAt, usable }) => {
      const row = {
        id: RAW_ACCOUNT_ID,
        accountId: 'google-subject',
        providerId: 'google',
        userId: RAW_USER_ID,
        accessToken: 'fixture-token',
        refreshToken: null,
        accessTokenExpiresAt: expiresAt,
        refreshTokenExpiresAt: null,
        updatedAt: new Date(0),
      }
      queueTableRows(credential, [
        { id: RAW_CREDENTIAL_ID, type: 'oauth', accountId: RAW_ACCOUNT_ID },
      ])
      queueTableRows(account, [row])
      await expect(
        resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'fixture')
      ).resolves.toEqual(usable ? { accessToken: 'fixture-token' } : null)

      queueTableRows(account, [row])
      await expect(getOAuthToken(RAW_USER_ID, 'google')).resolves.toBe(
        usable ? 'fixture-token' : null
      )

      const refresh = refreshTokenIfNeeded('fixture', row, RAW_ACCOUNT_ID)
      if (usable)
        await expect(refresh).resolves.toEqual({ accessToken: 'fixture-token', refreshed: false })
      else await expect(refresh).rejects.toThrow('reconnect the account')
      expect(mocks.refreshOAuthToken).not.toHaveBeenCalled()
      expect(mocks.coalesceLocally).not.toHaveBeenCalled()
    }
  )
})

describe('OAuth access-token refresh headroom', () => {
  const now = new Date('2026-09-17T12:00:00.000Z')

  function createOAuthAccount(remainingMs: number | null = 6_000) {
    return {
      id: RAW_ACCOUNT_ID,
      accountId: 'provider-subject',
      providerId: 'google-drive',
      userId: RAW_USER_ID,
      accessToken: 'original-access-token',
      refreshToken: 'original-refresh-token' as string | null,
      accessTokenExpiresAt: remainingMs === null ? null : new Date(now.getTime() + remainingMs),
      refreshTokenExpiresAt: null as Date | null,
      updatedAt: new Date(now.getTime() - 30 * 24 * 60 * 60_000),
    }
  }

  type OAuthAccount = ReturnType<typeof createOAuthAccount>

  function queueCredentialAccount(row: OAuthAccount) {
    queueTableRows(credential, [
      { id: RAW_CREDENTIAL_ID, type: 'oauth', accountId: RAW_ACCOUNT_ID },
    ])
    queueTableRows(account, [row])
  }

  const readers = [
    {
      name: 'credential bundle',
      throwsOnFailure: false,
      read: async (row: OAuthAccount) => {
        queueCredentialAccount(row)
        const bundle = await resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
        return bundle?.accessToken ?? null
      },
    },
    {
      name: 'provider token',
      throwsOnFailure: false,
      read: async (row: OAuthAccount) => {
        queueTableRows(account, [row])
        return getOAuthToken(RAW_USER_ID, row.providerId)
      },
    },
    {
      name: 'refresh result',
      throwsOnFailure: true,
      read: async (row: OAuthAccount) =>
        (await refreshTokenIfNeeded('test', row, RAW_ACCOUNT_ID)).accessToken,
    },
  ]

  beforeEach(() => {
    resetDbChainMock()
    vi.useFakeTimers()
    vi.setSystemTime(now)
    vi.mocked(isInstagramProvider).mockReturnValue(false)
    vi.mocked(shouldProactivelyRefreshInstagramToken).mockReturnValue(false)
    vi.mocked(isMicrosoftProvider).mockReturnValue(false)
    mocks.getRecentTerminalError.mockResolvedValue(null)
    mocks.coalesceLocally.mockImplementation(
      async (_key: string, producer: () => Promise<unknown>) => producer()
    )
    mocks.withLeaderLock.mockImplementation(async (options: { onLeader: () => Promise<unknown> }) =>
      options.onLeader()
    )
    mocks.refreshOAuthToken.mockResolvedValue({
      ok: true,
      accessToken: 'refreshed-access-token',
      refreshToken: 'rotated-refresh-token',
      expiresIn: 3600,
    })
    /** The rotated write matches the row unless a test makes the chain move first. */
    dbChainMockFns.returning.mockResolvedValue([{ id: RAW_ACCOUNT_ID }])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(isTerminalRefreshError).mockReturnValue(false)
    vi.mocked(isCredentialRevocationError).mockReturnValue(false)
    vi.mocked(isInstagramProvider).mockReturnValue(false)
    vi.mocked(shouldProactivelyRefreshInstagramToken).mockReturnValue(false)
    vi.mocked(isMicrosoftProvider).mockReturnValue(false)
  })

  describe.each(readers)('$name', ({ read, throwsOnFailure }) => {
    it.each([
      { providerId: 'google-drive', remainingMs: 120_000, refresh: 'wait' },
      { providerId: 'google-drive', remainingMs: 240_000, refresh: 'wait' },
      { providerId: 'google-drive', remainingMs: 300_000, refresh: 'wait' },
      { providerId: 'google-drive', remainingMs: 300_001, refresh: 'ahead' },
      /** Inside the refresh-ahead window for every account, whatever its jitter. */
      { providerId: 'google-drive', remainingMs: 540_000, refresh: 'ahead' },
      { providerId: 'google-drive', remainingMs: 600_001, refresh: 'none' },
      { providerId: 'google-drive', remainingMs: null, refresh: 'none' },
      { providerId: 'confluence', remainingMs: 300_000, refresh: 'wait' },
      { providerId: 'confluence', remainingMs: 300_001, refresh: 'none' },
      { providerId: 'confluence', remainingMs: 540_000, refresh: 'none' },
    ])(
      'handles $providerId with $remainingMs milliseconds remaining',
      async ({ providerId, remainingMs, refresh }) => {
        await expect(read({ ...createOAuthAccount(remainingMs), providerId })).resolves.toBe(
          refresh === 'wait' ? 'refreshed-access-token' : 'original-access-token'
        )
        if (refresh === 'ahead') {
          await vi.waitFor(() => expect(dbChainMockFns.set).toHaveBeenCalled())
        }
        expect(mocks.refreshOAuthToken).toHaveBeenCalledTimes(refresh === 'none' ? 0 : 1)
      }
    )

    it('uses a still-valid Google token while its refresh is still with the provider', async () => {
      const provider = createDeferred<unknown>()
      mocks.refreshOAuthToken.mockReturnValue(provider.promise)
      await expect(read(createOAuthAccount(360_000))).resolves.toBe('original-access-token')
      await vi.waitFor(() => expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce())
      expect(dbChainMockFns.set).not.toHaveBeenCalled()
      provider.resolve({
        ok: true,
        accessToken: 'refreshed-access-token',
        refreshToken: 'rotated-refresh-token',
        expiresIn: 3600,
      })
      await vi.waitFor(() =>
        expect(dbChainMockFns.set).toHaveBeenCalledWith(
          expect.objectContaining({
            accessToken: 'refreshed-access-token',
            refreshToken: 'rotated-refresh-token',
          })
        )
      )
      const guard = JSON.stringify(dbChainMockFns.where.mock.calls.at(-1))
      expect(guard).toContain('original-refresh-token')
    })

    it.each([
      {
        label: 'a provider not verified for refresh-ahead',
        providerId: 'confluence',
        remainingMs: 240_000,
      },
      {
        label: 'a Google token under the refresh floor',
        providerId: 'google-drive',
        remainingMs: 60_000,
      },
      {
        label: 'a Google token with less than five minutes left',
        providerId: 'google-drive',
        remainingMs: 240_000,
      },
      {
        label: 'a Google token with exactly five minutes left',
        providerId: 'google-drive',
        remainingMs: 300_000,
      },
    ])('waits for the provider with $label', async ({ providerId, remainingMs }) => {
      const provider = createDeferred<unknown>()
      mocks.refreshOAuthToken.mockReturnValue(provider.promise)
      let settled = false
      const pending = read({ ...createOAuthAccount(remainingMs), providerId }).finally(() => {
        settled = true
      })
      await vi.waitFor(() => expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce())
      await flushMicrotasks(20)
      expect(settled).toBe(false)
      provider.resolve({
        ok: true,
        accessToken: 'refreshed-access-token',
        refreshToken: 'rotated-refresh-token',
        expiresIn: 3600,
      })
      await expect(pending).resolves.toBe('refreshed-access-token')
    })

    it('still refreshes a missing access token without a known expiry', async () => {
      await expect(read({ ...createOAuthAccount(null), accessToken: '' })).resolves.toBe(
        'refreshed-access-token'
      )
    })

    it('does not fall back to a near-expired token when refresh fails', async () => {
      mocks.refreshOAuthToken.mockResolvedValue({ ok: false, errorCode: 'invalid_grant' })
      const result = read(createOAuthAccount(6_000))
      if (throwsOnFailure) await expect(result).rejects.toThrow('Failed to refresh token')
      else await expect(result).resolves.toBeNull()
      expect(dbChainMockFns.set).not.toHaveBeenCalled()
    })

    it('preserves Instagram proactive refresh and its healthy-token fallback', async () => {
      vi.mocked(isInstagramProvider).mockReturnValue(true)
      vi.mocked(shouldProactivelyRefreshInstagramToken).mockReturnValue(true)
      mocks.refreshOAuthToken.mockResolvedValue({ ok: false, errorCode: 'temporarily_unavailable' })
      await expect(
        read({ ...createOAuthAccount(3_600_000), providerId: 'instagram' })
      ).resolves.toBe('original-access-token')
      expect(mocks.refreshOAuthToken).toHaveBeenCalledTimes(1)
    })

    it('does not bypass Instagram minimum token age with the generic refresh window', async () => {
      vi.mocked(isInstagramProvider).mockReturnValue(true)
      vi.mocked(shouldProactivelyRefreshInstagramToken).mockReturnValue(false)
      await expect(
        read({ ...createOAuthAccount(), providerId: 'instagram', updatedAt: now })
      ).resolves.toBe('original-access-token')
      expect(shouldProactivelyRefreshInstagramToken).toHaveBeenCalledWith(
        expect.objectContaining({ updatedAt: now })
      )
      expect(mocks.refreshOAuthToken).not.toHaveBeenCalled()
    })
  })

  it('waits for the refresh leader instead of accepting its near-expired stored token', async () => {
    queueCredentialAccount(createOAuthAccount())
    queueTableRows(account, [createOAuthAccount()])
    queueTableRows(account, [{ ...createOAuthAccount(3_600_000), accessToken: 'leader-token' }])
    mocks.withLeaderLock.mockImplementation(
      async (options: { onFollower: () => Promise<string | null> }) => {
        expect(await options.onFollower()).toBeNull()
        return options.onFollower()
      }
    )
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toEqual({ accessToken: 'leader-token' })
    expect(mocks.refreshOAuthToken).not.toHaveBeenCalled()
  })

  it('rotates the chain only from the refresh token the refresh started from', async () => {
    queueCredentialAccount(createOAuthAccount())
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toEqual({ accessToken: 'refreshed-access-token' })
    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({ refreshToken: 'rotated-refresh-token' })
    )
    const guard = JSON.stringify(dbChainMockFns.where.mock.calls.at(-1))
    expect(guard).toContain('account.refreshToken')
    expect(guard).toContain('original-refresh-token')
  })

  /** A Google token with a minute left, so its caller waits for the refresh instead of using it. */
  const WAITED_GOOGLE_REMAINING_MS = 60_000

  it('returns no token when the rotation write finds the account gone', async () => {
    queueCredentialAccount(createOAuthAccount(WAITED_GOOGLE_REMAINING_MS))
    dbChainMockFns.returning.mockResolvedValueOnce([])
    queueTableRows(account, [createOAuthAccount()])
    queueTableRows(account, [])
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toBeNull()
  })

  it('does not flag a credential dead when a terminal failure follows a newer rotation', async () => {
    queueCredentialAccount(createOAuthAccount())
    vi.mocked(isTerminalRefreshError).mockReturnValue(true)
    mocks.refreshOAuthToken.mockResolvedValue({ ok: false, errorCode: 'invalid_client' })
    queueTableRows(account, [createOAuthAccount()])
    queueTableRows(account, [
      {
        ...createOAuthAccount(3_600_000),
        accessToken: 'winner-token',
        refreshToken: 'winner-refresh-token',
      },
    ])
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toEqual({ accessToken: 'winner-token' })
    expect(markCredentialDead).not.toHaveBeenCalled()
  })

  it('returns no token for a credential flagged dead, however long its stored token lasts', async () => {
    mocks.getRecentTerminalError.mockResolvedValue('invalid_client')
    queueCredentialAccount(createOAuthAccount(WAITED_GOOGLE_REMAINING_MS))
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toBeNull()
    expect(mocks.withLeaderLock).not.toHaveBeenCalled()
  })

  it('flags a credential dead on a terminal failure when its chain did not move', async () => {
    queueCredentialAccount(createOAuthAccount(WAITED_GOOGLE_REMAINING_MS))
    vi.mocked(isTerminalRefreshError).mockReturnValue(true)
    mocks.refreshOAuthToken.mockResolvedValue({ ok: false, errorCode: 'invalid_client' })
    queueTableRows(account, [createOAuthAccount()])
    queueTableRows(account, [createOAuthAccount()])
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toBeNull()
    expect(markCredentialDead).toHaveBeenCalledWith(expect.any(String), 'invalid_client')
  })

  it('uses the stored chain when the rotation write loses to a newer one', async () => {
    queueCredentialAccount(createOAuthAccount())
    /** Another writer rotated first: no row still holds the token this refresh started from. */
    dbChainMockFns.returning.mockResolvedValueOnce([])
    queueTableRows(account, [createOAuthAccount()])
    queueTableRows(account, [{ ...createOAuthAccount(3_600_000), accessToken: 'winner-token' }])
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toEqual({ accessToken: 'winner-token' })
    expect(mocks.refreshOAuthToken).toHaveBeenCalledTimes(1)
  })

  it('shares one background refresh across every caller served inside the refresh-ahead window', async () => {
    const { coalesceLocally } = await vi.importActual<
      typeof import('@/lib/concurrency/singleflight')
    >('@/lib/concurrency/singleflight')
    mocks.coalesceLocally.mockImplementation(coalesceLocally)
    const provider = createDeferred<unknown>()
    mocks.refreshOAuthToken.mockReturnValue(provider.promise)
    const row = createOAuthAccount(360_000)
    await expect(refreshTokenIfNeeded('test', row, RAW_ACCOUNT_ID)).resolves.toEqual({
      accessToken: 'original-access-token',
      refreshed: false,
    })
    await expect(refreshTokenIfNeeded('test', row, RAW_ACCOUNT_ID)).resolves.toEqual({
      accessToken: 'original-access-token',
      refreshed: false,
    })
    await vi.waitFor(() => expect(mocks.refreshOAuthToken).toHaveBeenCalled())
    provider.resolve({
      ok: true,
      accessToken: 'refreshed-access-token',
      refreshToken: 'rotated-refresh-token',
      expiresIn: 3600,
    })
    await vi.waitFor(() => expect(dbChainMockFns.set).toHaveBeenCalled())
    await flushMicrotasks()
    expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce()
  })

  it('uses a token another writer stored after the caller read the account instead of refreshing again', async () => {
    queueCredentialAccount(createOAuthAccount())
    queueTableRows(account, [
      { ...createOAuthAccount(3_600_000), accessToken: 'stored-meanwhile-token', updatedAt: now },
    ])
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toEqual({ accessToken: 'stored-meanwhile-token' })
    expect(mocks.refreshOAuthToken).not.toHaveBeenCalled()
  })

  it('refreshes when the token another writer stored is itself due to refresh ahead', async () => {
    queueCredentialAccount(createOAuthAccount())
    queueTableRows(account, [
      { ...createOAuthAccount(420_000), accessToken: 'stored-meanwhile-token', updatedAt: now },
    ])
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toEqual({ accessToken: 'refreshed-access-token' })
    expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce()
  })

  it.each([
    { remainingMs: 300_000, refresh: true },
    { remainingMs: 300_001, refresh: false },
  ])(
    'applies headroom to the shared Slack token with $remainingMs left',
    async ({ remainingMs, refresh }) => {
      const row = { ...createOAuthAccount(-1), providerId: 'slack', accountId: 'TEXAMPLE-usr_U1' }
      const chainVersion = new Date(0)
      mocks.getFreshestSlackChain.mockResolvedValue({
        accessToken: 'installation-access-token',
        refreshToken: 'installation-refresh-token',
        accessTokenExpiresAt: new Date(now.getTime() + remainingMs),
        chainVersion,
      })
      queueCredentialAccount(row)
      await expect(
        resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
      ).resolves.toEqual({
        accessToken: refresh ? 'refreshed-access-token' : 'installation-access-token',
      })
      expect(mocks.refreshOAuthToken).toHaveBeenCalledTimes(refresh ? 1 : 0)
      if (refresh)
        expect(mocks.refreshOAuthToken).toHaveBeenCalledWith('slack', 'installation-refresh-token')
      expect(fanOutSlackTokenChain).toHaveBeenCalledWith(
        'TEXAMPLE',
        expect.objectContaining({
          accessToken: refresh ? 'refreshed-access-token' : 'installation-access-token',
        }),
        refresh
          ? { ifChainUnchangedSince: chainVersion, freshlyIssued: true }
          : { ifChainUnchangedSince: chainVersion }
      )
    }
  )

  it('preserves Microsoft refresh-token aging without rejecting a healthy access token', async () => {
    vi.mocked(isMicrosoftProvider).mockReturnValue(true)
    mocks.refreshOAuthToken.mockResolvedValue({ ok: false, errorCode: 'temporarily_unavailable' })
    const row = {
      ...createOAuthAccount(3_600_000),
      providerId: 'microsoft-teams',
      refreshTokenExpiresAt: new Date(now.getTime() + 24 * 60 * 60_000),
    }
    queueCredentialAccount(row)
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toEqual({ accessToken: 'original-access-token' })
    await expect(refreshTokenIfNeeded('test', row, RAW_ACCOUNT_ID)).resolves.toEqual({
      accessToken: 'original-access-token',
      refreshed: false,
    })
    await vi.waitFor(() => expect(mocks.refreshOAuthToken).toHaveBeenCalledTimes(2))
  })

  it('stops a cancelled caller waiting while a concurrent caller still gets the refreshed token', async () => {
    const { coalesceLocally } = await vi.importActual<
      typeof import('@/lib/concurrency/singleflight')
    >('@/lib/concurrency/singleflight')
    mocks.coalesceLocally.mockImplementation(coalesceLocally)
    const provider = createDeferred<unknown>()
    mocks.refreshOAuthToken.mockReturnValue(provider.promise)
    const controller = new AbortController()
    const reason = new DOMException('Search deadline', 'TimeoutError')
    queueCredentialAccount(createOAuthAccount())
    queueCredentialAccount(createOAuthAccount())
    const cancelled = resolveCredentialTokenBundle(
      RAW_CREDENTIAL_ID,
      RAW_USER_ID,
      'test',
      undefined,
      undefined,
      { signal: controller.signal }
    )
    const concurrent = resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    await vi.waitFor(() => expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce())
    controller.abort(reason)
    await expect(cancelled).rejects.toBe(reason)
    provider.resolve({
      ok: true,
      accessToken: 'refreshed-access-token',
      refreshToken: 'rotated-refresh-token',
      expiresIn: 3600,
    })
    await expect(concurrent).resolves.toEqual({ accessToken: 'refreshed-access-token' })
    expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce()
  })
  describe('when a refresh lease is held by a refresh no process is running', () => {
    beforeEach(async () => {
      const { withLeaderLock } = await vi.importActual<
        typeof import('@/lib/concurrency/leader-lock')
      >('@/lib/concurrency/leader-lock')
      mocks.withLeaderLock.mockImplementation(withLeaderLock)
      redisConfigMockFns.mockAcquireLock.mockResolvedValueOnce(false)
    })

    it.each([
      { label: 'a Google token under the refresh floor', providerId: 'google-drive' },
      { label: 'a provider that cannot refresh ahead', providerId: 'confluence' },
    ])('refreshes $label once the follower takes over the lapsed lease', async ({ providerId }) => {
      queueCredentialAccount({ ...createOAuthAccount(240_000), providerId })
      const pending = resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
      await vi.advanceTimersByTimeAsync(31_000)
      await expect(pending).resolves.toEqual({ accessToken: 'refreshed-access-token' })
      expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce()
    })

    it('never serves the stored token under the refresh floor when a live holder keeps the lease', async () => {
      redisConfigMockFns.mockAcquireLock.mockResolvedValueOnce(false)
      queueCredentialAccount(createOAuthAccount(240_000))
      const pending = resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
      await vi.advanceTimersByTimeAsync(31_000)
      await expect(pending).resolves.toBeNull()
      expect(mocks.refreshOAuthToken).not.toHaveBeenCalled()
    })

    it('does not refresh again after taking over from a leader that flagged the credential dead', async () => {
      mocks.getRecentTerminalError
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce('invalid_client')
      queueCredentialAccount(createOAuthAccount(240_000))
      const pending = resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
      await vi.advanceTimersByTimeAsync(31_000)
      await expect(pending).resolves.toBeNull()
      expect(mocks.refreshOAuthToken).not.toHaveBeenCalled()
    })

    it('lets the follower take over before the in-process refresh times out', async () => {
      const { coalesceLocally } = await vi.importActual<
        typeof import('@/lib/concurrency/singleflight')
      >('@/lib/concurrency/singleflight')
      mocks.coalesceLocally.mockImplementation(coalesceLocally)
      queueCredentialAccount(createOAuthAccount(240_000))
      const pending = resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
      await vi.advanceTimersByTimeAsync(31_000)
      await expect(pending).resolves.toEqual({ accessToken: 'refreshed-access-token' })
    })
  })

  it('fails callers of a refresh hung in this process once it times out', async () => {
    const { coalesceLocally } = await vi.importActual<
      typeof import('@/lib/concurrency/singleflight')
    >('@/lib/concurrency/singleflight')
    mocks.coalesceLocally.mockImplementation(coalesceLocally)
    mocks.refreshOAuthToken.mockReturnValue(new Promise(() => {}))
    queueCredentialAccount(createOAuthAccount(100_000))
    let settled = false
    const pending = resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test').finally(
      () => {
        settled = true
      }
    )
    await vi.advanceTimersByTimeAsync(74_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(pending).resolves.toBeNull()
  })

  it('fails a Google chain the provider revokes even while its access token is valid', async () => {
    vi.mocked(isTerminalRefreshError).mockReturnValue(true)
    vi.mocked(isCredentialRevocationError).mockReturnValue(true)
    mocks.refreshOAuthToken.mockResolvedValue({ ok: false, errorCode: 'invalid_grant' })
    const row = createOAuthAccount(100_000)
    queueTableRows(account, [row])
    queueTableRows(account, [row])
    await expect(refreshTokenIfNeeded('test', row, RAW_ACCOUNT_ID)).rejects.toBeInstanceOf(
      CredentialRevokedError
    )
    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({ refreshRevokedCode: 'invalid_grant' })
    )
  })

  it('names a revoked credential to a caller that asks, and stays null for every other caller', async () => {
    vi.mocked(isTerminalRefreshError).mockReturnValue(true)
    vi.mocked(isCredentialRevocationError).mockReturnValue(true)
    mocks.refreshOAuthToken.mockResolvedValue({ ok: false, errorCode: 'invalid_grant' })
    const row = createOAuthAccount(100_000)
    queueCredentialAccount(row)
    queueTableRows(account, [row])

    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test', undefined, undefined, {
        throwIfRevoked: true,
      })
    ).rejects.toBeInstanceOf(CredentialRevokedError)

    queueCredentialAccount(row)
    queueTableRows(account, [row])
    await expect(
      resolveCredentialTokenBundle(RAW_CREDENTIAL_ID, RAW_USER_ID, 'test')
    ).resolves.toBeNull()
  })

  it.each(readers)(
    '$name rethrows an unavailable egress route instead of a missing, revoked or failed token',
    async ({ read }) => {
      mocks.refreshOAuthToken.mockRejectedValue(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))
      const row = createOAuthAccount(WAITED_GOOGLE_REMAINING_MS)
      queueTableRows(account, [row])
      await expect(read(row)).rejects.toBeInstanceOf(OutboundRoutingError)
      expect(dbChainMockFns.set).not.toHaveBeenCalledWith(
        expect.objectContaining({ refreshRevokedCode: expect.anything() })
      )
    }
  )

  it('answers a Microsoft caller from its valid token while refresh-token aging refreshes', async () => {
    vi.mocked(isMicrosoftProvider).mockReturnValue(true)
    const provider = createDeferred<unknown>()
    mocks.refreshOAuthToken.mockReturnValue(provider.promise)
    const row = {
      ...createOAuthAccount(3_600_000),
      providerId: 'microsoft-teams',
      refreshTokenExpiresAt: new Date(now.getTime() + 24 * 60 * 60_000),
    }
    await expect(refreshTokenIfNeeded('test', row, RAW_ACCOUNT_ID)).resolves.toEqual({
      accessToken: 'original-access-token',
      refreshed: false,
    })
    await vi.waitFor(() => expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce())
    expect(dbChainMockFns.set).not.toHaveBeenCalled()
    provider.resolve({
      ok: true,
      accessToken: 'refreshed-access-token',
      refreshToken: 'rotated-refresh-token',
      expiresIn: 3600,
    })
    await vi.waitFor(() =>
      expect(dbChainMockFns.set).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: 'refreshed-access-token' })
      )
    )
  })

  it('spreads refresh-ahead start across accounts expiring at the same moment', async () => {
    const row = createOAuthAccount(570_000)
    /** Chosen because their hashes fall on opposite sides of the 30s jitter cut, so a hash-rule change fails loudly. */
    await expect(refreshTokenIfNeeded('test', row, 'account-2')).resolves.toEqual({
      accessToken: 'original-access-token',
      refreshed: false,
    })
    await vi.waitFor(() => expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce())
    await expect(refreshTokenIfNeeded('test', row, 'account-c')).resolves.toEqual({
      accessToken: 'original-access-token',
      refreshed: false,
    })
    await flushMicrotasks(20)
    expect(mocks.refreshOAuthToken).toHaveBeenCalledOnce()
  })
})

describe('Google service-account token minting', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const fetchMock = vi.fn<typeof fetch>()
  const row = {
    type: 'service_account',
    providerId: GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID,
    revokedAt: null,
    encryptedServiceAccountKey: 'encrypted-google-key',
  }
  const driveScope = 'https://www.googleapis.com/auth/drive.readonly'
  const now = new Date('2026-09-09T18:00:00.000Z')
  const decryptedKey = {
    decrypted: JSON.stringify({
      client_email: 'crawler@qa-project.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
  }

  beforeEach(async () => {
    const { coalesceLocally } = await vi.importActual<
      typeof import('@/lib/concurrency/singleflight')
    >('@/lib/concurrency/singleflight')
    mocks.coalesceLocally.mockImplementation(coalesceLocally)
    resetDbChainMock()
    vi.useFakeTimers()
    vi.setSystemTime(now)
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockImplementation(async () => Response.json({ access_token: 'google-access-token' }))
    mocks.decryptSecret.mockResolvedValue(decryptedKey)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    { label: 'missing', rows: [] },
    { label: 'OAuth', rows: [{ ...row, type: 'oauth' }] },
    { label: 'another provider', rows: [{ ...row, providerId: 'atlassian-service-account' }] },
    { label: 'revoked', rows: [{ ...row, revokedAt: now }] },
    { label: 'missing key', rows: [{ ...row, encryptedServiceAccountKey: null }] },
  ])('rejects a $label credential before decryption or token exchange', async ({ rows }) => {
    queueTableRows(credential, rows)

    await expect(
      getServiceAccountToken('credential-1', [driveScope], 'member@example.com')
    ).rejects.toThrow('Google service account credential is unavailable')

    expect(mocks.decryptSecret).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.refreshOAuthToken).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'delegated Drive', scope: driveScope, subject: 'member@example.com' },
    {
      label: 'project-scoped Vertex',
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      subject: undefined,
    },
  ])('preserves $label JWT claims and signs with the validated key', async ({ scope, subject }) => {
    queueTableRows(credential, [row])

    await expect(getServiceAccountToken('credential-1', [scope], subject)).resolves.toBe(
      'google-access-token'
    )

    expect(mocks.decryptSecret).toHaveBeenCalledWith('encrypted-google-key')
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://oauth2.googleapis.com/token', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: expect.any(URLSearchParams),
      signal: expect.any(AbortSignal),
    })
    const body = fetchMock.mock.calls[0][1]?.body
    expect(body).toBeInstanceOf(URLSearchParams)
    if (!(body instanceof URLSearchParams)) throw new Error('Expected a JWT token exchange')
    expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const [header, payload, signature] = (body.get('assertion') ?? '').split('.')
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    })
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      iss: 'crawler@qa-project.iam.gserviceaccount.com',
      scope,
      aud: 'https://oauth2.googleapis.com/token',
      iat: now.getTime() / 1000,
      exp: now.getTime() / 1000 + 3600,
      ...(subject ? { sub: subject } : {}),
    })
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature, 'base64url')
      )
    ).toBe(true)
  })

  it('checks revocation again before every delegated token mint', async () => {
    queueTableRows(credential, [row])
    await getServiceAccountToken('credential-1', [driveScope], 'first@example.com')
    queueTableRows(credential, [{ ...row, revokedAt: now }])

    await expect(
      getServiceAccountToken('credential-1', [driveScope], 'second@example.com')
    ).rejects.toThrow('Google service account credential is unavailable')

    expect(mocks.decryptSecret).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shares one key read across concurrent mints', async () => {
    queueTableRows(credential, [row])
    await expect(
      Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          getServiceAccountToken('credential-1', [driveScope], `member-${index}@example.com`)
        )
      )
    ).resolves.toEqual(Array(6).fill('google-access-token'))
    expect(dbChainMockFns.select).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('stops a cancelled mint waiting on a shared key read while the others finish', async () => {
    queueTableRows(credential, [row])
    const decrypted = createDeferred<{ decrypted: string }>()
    mocks.decryptSecret.mockReturnValue(decrypted.promise)
    const controller = new AbortController()
    const reason = new DOMException('Caller cancelled', 'AbortError')
    const concurrent = getServiceAccountToken('credential-1', [driveScope], 'a@example.com')
    const cancelled = getServiceAccountToken('credential-1', [driveScope], 'b@example.com', {
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(mocks.decryptSecret).toHaveBeenCalledOnce())
    controller.abort(reason)
    await expect(cancelled).rejects.toBe(reason)
    decrypted.resolve(decryptedKey)
    await expect(concurrent).resolves.toBe('google-access-token')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('preserves cancellation through the service-account resolver registry', async () => {
    const controller = new AbortController()
    const reason = new DOMException('Caller cancelled', 'AbortError')
    controller.abort(reason)
    await expect(
      resolveServiceAccountToken(
        'credential-1',
        GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID,
        [driveScope],
        'member@example.com',
        { signal: controller.signal }
      )
    ).rejects.toBe(reason)
    expect(mocks.decryptSecret).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('retains the Google error code for actionable setup failures', async () => {
    queueTableRows(credential, [row])
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: 'unauthorized_client', error_description: RAW_PROVIDER_ERROR },
        { status: 401 }
      )
    )
    const error = await getServiceAccountToken(
      'credential-1',
      [driveScope],
      'admin@example.com'
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(ServiceAccountTokenError)
    expect(error).toMatchObject({
      statusCode: 401,
      errorCode: 'unauthorized_client',
      errorDescription: RAW_PROVIDER_ERROR,
    })
    expect(serviceLogger.error).toHaveBeenCalledWith('Service account token exchange failed', {
      status: 401,
      subject: 'admin@example.com',
      scopes: [driveScope],
      errorCode: 'unauthorized_client',
    })
    expect(JSON.stringify(loggedCalls('error'))).not.toContain(RAW_PROVIDER_ERROR)
  })

  it('keeps token errors private for selectors', async () => {
    queueTableRows(credential, [row])
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: 'unauthorized_client', error_description: RAW_PROVIDER_ERROR },
        { status: 401 }
      )
    )
    await expect(
      getServiceAccountToken('credential-1', [driveScope], 'admin@example.com', {
        privacyMode: 'selector',
      })
    ).rejects.toMatchObject({
      statusCode: 401,
      errorCode: undefined,
      errorDescription: 'Token exchange failed: 401',
    })
    expect(JSON.stringify(loggedCalls('error'))).not.toContain(RAW_PROVIDER_ERROR)
  })

  it.each(['<html>Unavailable</html>', '{"error":42,"error_description":{}}'])(
    'handles malformed provider errors without losing the HTTP status: %s',
    async (body) => {
      queueTableRows(credential, [row])
      fetchMock.mockResolvedValueOnce(new Response(body, { status: 400 }))
      await expect(getServiceAccountToken('credential-1', [driveScope])).rejects.toMatchObject({
        statusCode: 400,
        errorCode: undefined,
        errorDescription: 'Token exchange failed: 400',
      })
    }
  )

  it('continues to hide invalid-signature details', async () => {
    queueTableRows(credential, [row])
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: 'invalid_grant', error_description: 'Invalid signature: private key details' },
        { status: 400 }
      )
    )
    await expect(getServiceAccountToken('credential-1', [driveScope])).rejects.toMatchObject({
      statusCode: 400,
      errorCode: 'invalid_grant',
      errorDescription: 'Invalid account credentials.',
    })
  })

  it('returns the existing typed error after bounded transient retries and keeps selectors private', async () => {
    queueTableRows(credential, [row])
    fetchMock.mockImplementation(async () =>
      Response.json(
        {
          error: 'temporarily_unavailable',
          error_description: RAW_PROVIDER_ERROR,
        },
        { status: 503 }
      )
    )
    const request = getServiceAccountToken('credential-1', [driveScope], 'private@example.com', {
      privacyMode: 'selector',
    })
    const checked = expect(request).rejects.toMatchObject({
      name: 'ServiceAccountTokenError',
      statusCode: 503,
      errorCode: undefined,
      errorDescription: 'Token exchange failed: 503',
    })
    await vi.runAllTimersAsync()
    await checked
    expect(fetchMock).toHaveBeenCalledTimes(3)
    const logs = JSON.stringify(loggedCalls('info', 'warn', 'error'))
    expect(logs).not.toContain(RAW_PROVIDER_ERROR)
    expect(logs).not.toContain('private@example.com')
    expect(logs).not.toContain('crawler@qa-project.iam.gserviceaccount.com')
  })

  it('retains the HTTP status when an error payload exceeds the response limit', async () => {
    queueTableRows(credential, [row])
    fetchMock.mockResolvedValueOnce(new Response('x'.repeat(100_000), { status: 400 }))
    await expect(getServiceAccountToken('credential-1', [driveScope])).rejects.toMatchObject({
      statusCode: 400,
      errorDescription: 'Token exchange failed: 400',
    })
    expect(JSON.stringify(loggedCalls('error'))).not.toContain('xxxx')
  })

  it('signs the same JSON-key request whether or not the caller names its service', async () => {
    queueTableRows(credential, [row])
    await getServiceAccountToken('credential-1', [driveScope], 'member@example.com')
    queueTableRows(credential, [row])
    await getServiceAccountToken('credential-1', [driveScope], 'member@example.com', {
      service: 'google-drive',
    })

    const [withoutService, withService] = fetchMock.mock.calls.map(([url, init]) => [
      String(url),
      String(init?.body),
    ])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(withService).toEqual(withoutService)
  })

  describe('a keyless credential', () => {
    const keylessSecret = {
      decrypted: JSON.stringify({
        type: 'google_workload_identity_v1',
        config: {
          projectNumber: '123456789012',
          poolId: 'sim-pool',
          providerId: 'sim-oidc',
          serviceAccountEmail: 'bq-runner@analytics-prod.iam.gserviceaccount.com',
          subject: 'sim:workspace:ws-1:credential:abcdef0123456789',
        },
      }),
    }

    it('refuses an impersonated Workspace user instead of signing a delegation JWT', async () => {
      queueTableRows(credential, [row])
      mocks.decryptSecret.mockResolvedValue(keylessSecret)

      await expect(
        getServiceAccountToken('credential-1', [driveScope], 'member@example.com', {
          service: 'google-bigquery',
        })
      ).rejects.toMatchObject({ code: 'unsupported_use' })
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('mints through federation, not a JWT, for the BigQuery tool the resolver dispatches', async () => {
      queueTableRows(credential, [row])
      mocks.decryptSecret.mockResolvedValue(keylessSecret)
      fetchMock.mockImplementation(async (input) =>
        String(input).startsWith('https://sts.googleapis.com/')
          ? Response.json({ access_token: 'federated-token' })
          : Response.json({ accessToken: 'bigquery-token', expireTime: '2026-09-09T19:00:00Z' })
      )
      const bigQueryScope = 'https://www.googleapis.com/auth/bigquery'

      await expect(
        resolveServiceAccountToken(
          'credential-keyless',
          GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID,
          [bigQueryScope],
          undefined,
          { service: 'google-bigquery' }
        )
      ).resolves.toEqual({ accessToken: 'bigquery-token' })
      expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
        'https://sts.googleapis.com/v1/token',
        'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/bq-runner%40analytics-prod.iam.gserviceaccount.com:generateAccessToken',
      ])
    })

    it('refuses a Workspace tool the resolver dispatches to it', async () => {
      queueTableRows(credential, [row])
      mocks.decryptSecret.mockResolvedValue(keylessSecret)

      await expect(
        resolveServiceAccountToken(
          'credential-1',
          GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID,
          [driveScope],
          undefined,
          { service: 'google-drive' }
        )
      ).rejects.toMatchObject({ code: 'unsupported_use' })
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })
})

describe('getCredentialTerminalRefreshError', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.getRecentTerminalError.mockResolvedValue(null)
  })

  it('reads the flag on the account the credential resolves to', async () => {
    queueTableRows(credential, [
      { id: RAW_CREDENTIAL_ID, type: 'oauth', accountId: RAW_ACCOUNT_ID },
    ])
    queueTableRows(account, [{ providerId: 'confluence', providerAccountId: 'provider-subject' }])
    mocks.getRecentTerminalError.mockResolvedValueOnce('invalid_grant')
    await expect(getCredentialTerminalRefreshError(RAW_CREDENTIAL_ID)).resolves.toEqual({
      errorCode: 'invalid_grant',
      providerId: 'confluence',
    })
    expect(mocks.getRecentTerminalError).toHaveBeenCalledWith(
      getOAuthRefreshCoordinationIdentity(RAW_ACCOUNT_ID)
    )
  })

  it('reads a Slack credential on its installation, the scope its refresh is flagged under', async () => {
    queueTableRows(credential, [
      { id: RAW_CREDENTIAL_ID, type: 'oauth', accountId: RAW_ACCOUNT_ID },
    ])
    queueTableRows(account, [{ providerId: 'slack', providerAccountId: 'TEXAMPLE-usr_U1' }])
    await getCredentialTerminalRefreshError(RAW_CREDENTIAL_ID)
    expect(mocks.getRecentTerminalError).toHaveBeenCalledWith(
      getOAuthRefreshCoordinationIdentity('slack:TEXAMPLE')
    )
  })

  it('reports nothing for a service account, which never refreshes a chain', async () => {
    queueTableRows(credential, [
      { id: RAW_CREDENTIAL_ID, type: 'service_account', accountId: null },
    ])
    await expect(getCredentialTerminalRefreshError(RAW_CREDENTIAL_ID)).resolves.toBeNull()
    expect(mocks.getRecentTerminalError).not.toHaveBeenCalled()
  })
})

describe('OCI service-account resolver', () => {
  it('returns only the authoritative resolved credential ID for hidden in-process handoff', async () => {
    await expect(
      resolveServiceAccountToken(
        'credential-authoritative',
        'oci-api-key-service-account',
        [],
        undefined
      )
    ).resolves.toEqual({ accessToken: 'credential-authoritative' })
  })
})

describe('token provider credentials saved in client-credentials mode', () => {
  const fetchMock = vi.fn<typeof fetch>()
  const shopifyBlob = {
    type: 'token_service_account',
    providerId: 'shopify-service-account',
    authMethod: 'client_credentials',
    clientId: 'client-1',
    clientSecret: 'secret-1',
    domain: 'acme.myshopify.com',
  }

  beforeEach(() => {
    resetDbChainMock()
    vi.clearAllMocks()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    mocks.coalesceLocally.mockImplementation(
      async (_key: string, producer: () => Promise<unknown>) => producer()
    )
  })

  function storeBlob(credentialId: string, blob: Record<string, unknown>, reads = 1) {
    for (let read = 0; read < reads; read++) {
      queueTableRows(credential, [{ encryptedServiceAccountKey: `enc-${credentialId}` }])
    }
    mocks.decryptSecret.mockResolvedValue({ decrypted: JSON.stringify(blob) })
  }

  it('mints a Shopify token with the stored client credentials and returns the store domain', async () => {
    storeBlob('shopify-cc-1', shopifyBlob)
    fetchMock.mockResolvedValue(Response.json({ access_token: 'minted', expires_in: 86399 }))

    await expect(
      resolveServiceAccountToken('shopify-cc-1', 'shopify-service-account')
    ).resolves.toEqual({ accessToken: 'minted', domain: 'acme.myshopify.com' })
    const request = new Request(fetchMock.mock.calls[0][0], fetchMock.mock.calls[0][1])
    expect(request.url).toBe('https://acme.myshopify.com/admin/oauth/access_token')
    expect(mocks.decryptSecret).toHaveBeenCalledTimes(1)
  })

  it('leaves a coordinated Shopify token to the coordinator instead of caching it per instance', async () => {
    storeBlob('shopify-cc-2', shopifyBlob, 2)
    fetchMock.mockImplementation(async () =>
      Response.json({ access_token: `minted-${fetchMock.mock.calls.length}`, expires_in: 86399 })
    )

    await resolveServiceAccountToken('shopify-cc-2', 'shopify-service-account')
    await expect(
      resolveServiceAccountToken('shopify-cc-2', 'shopify-service-account')
    ).resolves.toMatchObject({ accessToken: 'minted-2' })
  })

  it('leaves a Linear app token to the coordinator instead of caching it per instance', async () => {
    const linearBlob = {
      type: 'token_service_account',
      providerId: 'linear-service-account',
      authMethod: 'client_credentials',
      clientId: 'linear-client',
      clientSecret: 'linear-secret',
    }
    fetchMock.mockImplementation(async () =>
      Response.json({
        access_token: `lin_oauth_${fetchMock.mock.calls.length}`,
        expires_in: 2_591_999,
      })
    )
    storeBlob('linear-cc', linearBlob, 2)

    await expect(
      resolveServiceAccountToken('linear-cc', 'linear-service-account')
    ).resolves.toEqual({ accessToken: 'lin_oauth_1', domain: undefined })
    await expect(
      resolveServiceAccountToken('linear-cc', 'linear-service-account')
    ).resolves.toMatchObject({ accessToken: 'lin_oauth_2' })
  })

  it('marks a minted ServiceNow token as a bearer token, and a saved login as before', async () => {
    hoisted.mintServiceNowToken.mockResolvedValue({
      accessToken: 'sn-minted',
      expiresInSeconds: 1799,
    })
    storeBlob('servicenow-cc', {
      type: 'token_service_account',
      providerId: 'servicenow-service-account',
      authMethod: 'client_credentials',
      clientId: 'sn-client',
      clientSecret: 'sn-secret',
      domain: 'https://acme.service-now.com',
    })

    await expect(
      resolveServiceAccountToken('servicenow-cc', 'servicenow-service-account')
    ).resolves.toEqual({
      accessToken: 'sn-minted',
      domain: 'https://acme.service-now.com',
      authStyle: 'bearer',
    })

    storeBlob('servicenow-login', {
      type: 'token_service_account',
      providerId: 'servicenow-service-account',
      apiToken: 'saved-password',
      providerWorkspaceId: 'integration.user',
      domain: 'https://acme.service-now.com',
    })
    await expect(
      resolveServiceAccountToken('servicenow-login', 'servicenow-service-account')
    ).resolves.toEqual({
      accessToken: 'saved-password',
      domain: 'https://acme.service-now.com',
      providerWorkspaceId: 'integration.user',
    })
  })

  it('marks a saved Splunk username and password as basic, and a saved token as before', async () => {
    storeBlob('splunk-login', {
      type: 'token_service_account',
      providerId: 'splunk-service-account',
      apiToken: 'saved-password',
      providerWorkspaceId: 'svc-sim',
      domain: 'https://splunk.example.com:8089',
    })
    await expect(
      resolveServiceAccountToken('splunk-login', 'splunk-service-account')
    ).resolves.toEqual({
      accessToken: 'saved-password',
      domain: 'https://splunk.example.com:8089',
      providerWorkspaceId: 'svc-sim',
      authStyle: 'basic',
    })

    storeBlob('splunk-token', {
      type: 'token_service_account',
      providerId: 'splunk-service-account',
      apiToken: 'splunk-token',
      domain: 'https://splunk.example.com:8089',
    })
    await expect(
      resolveServiceAccountToken('splunk-token', 'splunk-service-account')
    ).resolves.toEqual({
      accessToken: 'splunk-token',
      domain: 'https://splunk.example.com:8089',
      providerWorkspaceId: undefined,
    })
  })

  it('still returns a pasted Shopify token as is', async () => {
    storeBlob(
      'shopify-pasted',
      {
        type: 'token_service_account',
        providerId: 'shopify-service-account',
        apiToken: 'shpat_pasted',
        domain: 'acme.myshopify.com',
      },
      1
    )

    await expect(
      resolveServiceAccountToken('shopify-pasted', 'shopify-service-account')
    ).resolves.toEqual({
      accessToken: 'shpat_pasted',
      domain: 'acme.myshopify.com',
      providerWorkspaceId: undefined,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a client-credentials blob stored under another provider', async () => {
    storeBlob('shopify-wrong', { ...shopifyBlob, providerId: 'hubspot-service-account' }, 1)

    await expect(
      resolveServiceAccountToken('shopify-wrong', 'shopify-service-account')
    ).rejects.toThrow('malformed')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('token credentials saved before their provider had a region or host to choose', () => {
  function storeBlob(blob: Record<string, unknown>) {
    queueTableRows(credential, [{ encryptedServiceAccountKey: 'enc-legacy' }])
    mocks.decryptSecret.mockResolvedValue({ decrypted: JSON.stringify(blob) })
  }

  beforeEach(() => {
    resetDbChainMock()
  })

  it.each([
    ['launchdarkly-service-account', 'us'],
    ['langsmith-service-account', 'us'],
    ['square-service-account', 'production'],
    ['sendgrid-service-account', 'global'],
    ['hex-service-account', 'app.hex.tech'],
    ['sentry-service-account', 'us'],
  ])(
    'resolves a %s token stored without one to the host it always used (%s)',
    async (providerId, domain) => {
      storeBlob({ type: 'token_service_account', providerId, apiToken: 'legacy-token' })

      await expect(resolveServiceAccountToken('legacy-1', providerId)).resolves.toMatchObject({
        accessToken: 'legacy-token',
        domain,
      })
    }
  )

  it('keeps the region a newer credential was saved with', async () => {
    storeBlob({
      type: 'token_service_account',
      providerId: 'launchdarkly-service-account',
      apiToken: 'eu-token',
      domain: 'eu',
    })

    await expect(
      resolveServiceAccountToken('eu-1', 'launchdarkly-service-account')
    ).resolves.toMatchObject({ accessToken: 'eu-token', domain: 'eu' })
  })
})

describe('Atlassian service-account resolution', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    resetDbChainMock()
    vi.clearAllMocks()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    mocks.coalesceLocally.mockImplementation(
      async (_key: string, producer: () => Promise<unknown>) => producer()
    )
  })

  function storeBlob(blob: Record<string, unknown>, reads: number) {
    for (let read = 0; read < reads; read++) {
      queueTableRows(credential, [{ encryptedServiceAccountKey: 'enc-atlassian' }])
    }
    mocks.decryptSecret.mockResolvedValue({ decrypted: JSON.stringify(blob) })
  }

  it('mints a token for an OAuth 2.0 credential and keeps its site binding', async () => {
    storeBlob(
      {
        type: 'atlassian_service_account',
        authMethod: 'client_credentials',
        clientId: 'atl-client',
        clientSecret: 'atl-secret',
        domain: 'acme.atlassian.net',
        cloudId: 'cloud-1',
        atlassianProduct: 'jira',
      },
      1
    )
    fetchMock.mockResolvedValue(Response.json({ access_token: 'atl-minted', expires_in: 3600 }))

    await expect(
      resolveServiceAccountToken('atl-cc', 'atlassian-service-account')
    ).resolves.toEqual({
      accessToken: 'atl-minted',
      cloudId: 'cloud-1',
      domain: 'acme.atlassian.net',
    })
    expect(new Request(fetchMock.mock.calls[0][0], fetchMock.mock.calls[0][1]).url).toBe(
      'https://auth.atlassian.com/oauth/token'
    )
    expect(mocks.decryptSecret).toHaveBeenCalledTimes(1)
  })

  it('still returns a scoped API token as is', async () => {
    storeBlob(
      {
        type: 'atlassian_service_account',
        apiToken: 'scoped-token',
        domain: 'acme.atlassian.net',
        cloudId: 'cloud-1',
      },
      1
    )

    await expect(
      resolveServiceAccountToken('atl-token', 'atlassian-service-account')
    ).resolves.toEqual({
      accessToken: 'scoped-token',
      cloudId: 'cloud-1',
      domain: 'acme.atlassian.net',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a blob with neither a token nor a complete OAuth 2.0 credential', async () => {
    storeBlob(
      {
        type: 'atlassian_service_account',
        authMethod: 'client_credentials',
        clientId: 'atl-client',
        domain: 'acme.atlassian.net',
        cloudId: 'cloud-1',
      },
      1
    )

    await expect(
      resolveServiceAccountToken('atl-broken', 'atlassian-service-account')
    ).rejects.toThrow('malformed')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
