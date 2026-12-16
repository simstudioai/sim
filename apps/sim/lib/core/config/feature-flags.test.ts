import { mockEnvObject, setEnv } from '@sim/testing/mocks/env.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeatureFlagContext, FeatureFlagName } from '@/lib/core/config/feature-flags'

const { mockFetch, mockIsPlatformAdmin } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockIsPlatformAdmin: vi.fn(),
}))

vi.mock('@/lib/core/config/appconfig', () => ({
  fetchAppConfigProfile: mockFetch,
}))

vi.mock('@/lib/permissions/super-user', () => ({
  isPlatformAdmin: mockIsPlatformAdmin,
}))

/**
 * Query-suffixed import gives this file a private instance of the module under
 * test. Under `isolate: false` the worker's module graph is shared across test
 * files, so the plain specifier may already be cached with the real
 * appconfig/env/env-flags bindings (mocks never reach an already-evaluated
 * module) — and evaluating it here under this file's mocks would poison it for
 * later files. The suffixed id is unique to this file, so it always evaluates
 * fresh with the mocks above.
 */
declare module '@/lib/core/config/feature-flags?feature-flags-test' {
  // biome-ignore lint/suspicious/noExportsInTest: ambient type re-declaration for the query-suffixed specifier, not a runtime export
  export * from '@/lib/core/config/feature-flags'
}

import {
  getFeatureFlags,
  isFeatureEnabled,
  isFeatureKnownEnabled,
} from '@/lib/core/config/feature-flags?feature-flags-test'

const envRef = mockEnvObject
setEnv({
  APPCONFIG_APPLICATION: 'sim-staging',
  APPCONFIG_ENVIRONMENT: 'staging',
  DASHBOARDS: undefined,
  MSHIP_MODEL_SELECTOR: undefined,
  AGENT_MEMORY_HISTORY: undefined,
  KNOWLEDGE_MEMBER_ACCESS: undefined,
  SLACK_SEARCH_SHARED_APP: undefined,
})

/** Make `getFeatureFlags` resolve to `doc` via the AppConfig path (also exercises parseConfig). */
function withAppConfig(doc: unknown) {
  setEnvFlags({ isAppConfigEnabled: true })
  mockFetch.mockImplementation((_ids, parse) => Promise.resolve(parse(doc)))
}

/**
 * `isFeatureEnabled` only accepts registered `FeatureFlagName`s. These tests
 * exercise the evaluation logic with throwaway flag names supplied through the
 * AppConfig document, cast to `FeatureFlagName` through this helper.
 */
const enabled = (flag: string, ctx?: FeatureFlagContext) =>
  isFeatureEnabled(flag as FeatureFlagName, ctx)

afterAll(resetEnvFlagsMock)

describe('isFeatureKnownEnabled', () => {
  it('answers from the document, and not at all when it could not be read', async () => {
    const known = () =>
      isFeatureKnownEnabled('meetings-included' as FeatureFlagName, { orgId: 'org-1' })
    withAppConfig({ 'meetings-included': { orgIds: ['org-1'] } })
    expect(await known()).toBe(true)
    withAppConfig({})
    expect(await known()).toBe(false)
    mockFetch.mockResolvedValue(null)
    expect(await known()).toBeNull()
  })
})

describe('getFeatureFlags', () => {
  beforeEach(() => {
    setEnvFlags({ isAppConfigEnabled: false })
    envRef.AGENT_MEMORY_HISTORY = undefined
    envRef.DASHBOARDS = undefined
    envRef.PROJECTS = undefined
  })

  it('uses the projects AppConfig flag with PROJECTS only as an off-AppConfig fallback', async () => {
    expect(await isFeatureEnabled('projects')).toBe(false)
    envRef.PROJECTS = true
    expect(await isFeatureEnabled('projects')).toBe(true)
    withAppConfig({ projects: { enabled: false } })
    expect(await isFeatureEnabled('projects')).toBe(false)
    envRef.PROJECTS = false
    withAppConfig({ projects: { enabled: true } })
    expect(await isFeatureEnabled('projects')).toBe(true)
    envRef.PROJECTS = undefined
  })

  it('derives flags from fallback secrets when AppConfig is disabled, without fetching', async () => {
    const flags = await getFeatureFlags()
    // All registered flags should be present, disabled (env vars unset in test env)
    expect(flags['trigger-eu-region']).toEqual({ enabled: false })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('falls back to the secret-derived document when the fetch yields null', async () => {
    setEnvFlags({ isAppConfigEnabled: true })
    mockFetch.mockResolvedValue(null)
    const flags = await getFeatureFlags()
    expect(flags['trigger-eu-region']).toEqual({ enabled: false })
  })
})

describe('isFeatureEnabled', () => {
  beforeEach(() => {
    setEnvFlags({ isAppConfigEnabled: false })
    envRef.KNOWLEDGE_MEMBER_ACCESS = undefined
    envRef.SLACK_SEARCH_SHARED_APP = undefined
  })

  describe('slack-search-shared-app flag', () => {
    it('enables only the allowlisted organization', async () => {
      withAppConfig({ 'slack-search-shared-app': { enabled: false, orgIds: ['review-org'] } })
      expect(await isFeatureEnabled('slack-search-shared-app', { orgId: 'review-org' })).toBe(true)
      expect(await isFeatureEnabled('slack-search-shared-app', { orgId: 'other-org' })).toBe(false)
      expect(await isFeatureEnabled('slack-search-shared-app')).toBe(false)
      expect(mockIsPlatformAdmin).not.toHaveBeenCalled()
    })

    it('does not grant organization access from user or workspace targeting', async () => {
      withAppConfig({
        'slack-search-shared-app': {
          userIds: ['review-org'],
          workspaceIds: ['review-org'],
          adminEnabled: true,
        },
      })
      expect(await isFeatureEnabled('slack-search-shared-app', { orgId: 'review-org' })).toBe(false)
      expect(mockIsPlatformAdmin).not.toHaveBeenCalled()
    })
  })

  describe('knowledge-member-access flag', () => {
    it('opens for an allowlisted workspace only', async () => {
      withAppConfig({ 'knowledge-member-access': { workspaceIds: ['ws-1'] } })
      expect(
        await isFeatureEnabled('knowledge-member-access', { workspaceId: 'ws-1', userId: 'u1' })
      ).toBe(true)
      expect(
        await isFeatureEnabled('knowledge-member-access', { workspaceId: 'ws-2', userId: 'u1' })
      ).toBe(false)
      expect(mockIsPlatformAdmin).not.toHaveBeenCalled()
    })

    it('opens for a platform admin in any workspace', async () => {
      withAppConfig({ 'knowledge-member-access': { workspaceIds: ['ws-1'], adminEnabled: true } })
      mockIsPlatformAdmin.mockResolvedValue(true)
      expect(
        await isFeatureEnabled('knowledge-member-access', { workspaceId: 'ws-2', userId: 'admin' })
      ).toBe(true)
      mockIsPlatformAdmin.mockResolvedValue(false)
      expect(
        await isFeatureEnabled('knowledge-member-access', { workspaceId: 'ws-2', userId: 'u1' })
      ).toBe(false)
      expect(await isFeatureEnabled('knowledge-member-access', { workspaceId: 'ws-2' })).toBe(false)
    })
  })

  it('matches the workspaceIds clause', async () => {
    withAppConfig({ f: { workspaceIds: ['ws-1'] } })
    expect(await enabled('f', { workspaceId: 'ws-1' })).toBe(true)
    expect(await enabled('f', { workspaceId: 'ws-2' })).toBe(false)
    expect(await enabled('f', { userId: 'ws-1' })).toBe(false)
  })

  it('returns false for an unknown flag', async () => {
    withAppConfig({})
    expect(await enabled('missing', { userId: 'u1' })).toBe(false)
  })

  it('matches the userId allowlist', async () => {
    withAppConfig({ f: { userIds: ['u1'] } })
    expect(await enabled('f', { userId: 'u1' })).toBe(true)
    expect(await enabled('f', { userId: 'u2' })).toBe(false)
    expect(await enabled('f', {})).toBe(false)
  })

  it('matches the orgId allowlist', async () => {
    withAppConfig({ f: { orgIds: ['o1'] } })
    expect(await enabled('f', { orgId: 'o1' })).toBe(true)
    expect(await enabled('f', { orgId: 'o2' })).toBe(false)
  })

  describe('admin clause (lazy resolution)', () => {
    it('resolves admin from userId when adminEnabled is the deciding clause', async () => {
      withAppConfig({ f: { adminEnabled: true } })
      mockIsPlatformAdmin.mockResolvedValue(true)
      expect(await enabled('f', { userId: 'u1' })).toBe(true)
      expect(mockIsPlatformAdmin).toHaveBeenCalledWith('u1')

      mockIsPlatformAdmin.mockResolvedValue(false)
      expect(await enabled('f', { userId: 'u2' })).toBe(false)
    })

    it('uses the isAdmin override without querying', async () => {
      withAppConfig({ f: { adminEnabled: true } })
      expect(await enabled('f', { userId: 'u1', isAdmin: true })).toBe(true)
      expect(mockIsPlatformAdmin).not.toHaveBeenCalled()
    })

    it('resolves to false without querying when userId is absent', async () => {
      withAppConfig({ f: { adminEnabled: true } })
      expect(await enabled('f', { orgId: 'o1' })).toBe(false)
      expect(mockIsPlatformAdmin).not.toHaveBeenCalled()
    })
  })
})
