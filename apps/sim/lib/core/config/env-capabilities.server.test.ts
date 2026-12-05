import { resetEnvMock, setEnv } from '@sim/testing'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest'
import {
  getSelectedSandboxProviderId,
  inspectConfiguredOAuthClient,
  reportSandboxConfiguration,
  requireConfiguredOAuthClient,
} from '@/lib/core/config/env-capabilities.server'

const capabilityLogger = getMockLogger('EnvCapabilities')

describe('server environment capabilities', () => {
  beforeEach(() => {
    setEnv({
      SHOPIFY_CLIENT_ID: undefined,
      SHOPIFY_CLIENT_SECRET: undefined,
      SLACK_CLIENT_ID: undefined,
      SLACK_CLIENT_SECRET: undefined,
      SANDBOX_PROVIDER: undefined,
      DAYTONA_API_KEY: undefined,
      DAYTONA_FUNCTION_SNAPSHOT_ID: undefined,
    })
  })

  afterAll(resetEnvMock)

  it('inspects partial OAuth configuration without throwing', () => {
    setEnv({ SLACK_CLIENT_ID: 'slack-client' })

    expect(inspectConfiguredOAuthClient('slack')).toEqual({
      state: 'partial',
      missingFields: ['SLACK_CLIENT_SECRET'],
      setupCommand: 'npx sim-setup add integration slack',
    })
  })

  it('fails fast when an OAuth client is absent', () => {
    expect(() => requireConfiguredOAuthClient('shopify')).toThrow(
      'OAuth client shopify is not configured. Run npx sim-setup add integration shopify.'
    )
  })

  it('does not expose non-string OAuth values as configured credentials', () => {
    setEnv({
      SHOPIFY_CLIENT_ID: true,
      SHOPIFY_CLIENT_SECRET: 'shopify-secret',
    })

    expect(inspectConfiguredOAuthClient('shopify')).toMatchObject({
      state: 'partial',
      missingFields: ['SHOPIFY_CLIENT_ID'],
    })
    expect(() => requireConfiguredOAuthClient('shopify')).toThrow(/SHOPIFY_CLIENT_ID/)
  })

  it('returns the validated values with capability-specific field types', () => {
    setEnv({
      SHOPIFY_CLIENT_ID: 'shopify-client',
      SHOPIFY_CLIENT_SECRET: 'shopify-secret',
    })

    const configured = requireConfiguredOAuthClient('shopify')

    expect(configured.values).toEqual({
      SHOPIFY_CLIENT_ID: 'shopify-client',
      SHOPIFY_CLIENT_SECRET: 'shopify-secret',
    })
    expectTypeOf(configured.values.SHOPIFY_CLIENT_ID).toEqualTypeOf<string>()
    expectTypeOf(configured.values.SHOPIFY_CLIENT_SECRET).toEqualTypeOf<string>()
  })

  it('selects a sandbox adapter without requiring a Function base', () => {
    setEnv({ SANDBOX_PROVIDER: 'daytona', DAYTONA_API_KEY: 'daytona-key' })

    expect(getSelectedSandboxProviderId()).toBe('daytona')
  })

  it('rejects an unknown sandbox provider during selection', () => {
    setEnv({ SANDBOX_PROVIDER: 'modal' })

    expect(() => getSelectedSandboxProviderId()).toThrow(
      'Unknown SANDBOX_PROVIDER "modal". Expected one of: e2b, daytona'
    )
  })

  describe('sandbox configuration report at boot', () => {
    beforeEach(() => {
      capabilityLogger.warn.mockClear()
      setEnv({
        SANDBOX_K8S_RUNTIME_CLASS: undefined,
        SANDBOX_K8S_ALLOW_UNISOLATED: undefined,
        TRIGGER_DEV_ENABLED: undefined,
        E2B_ENABLED: undefined,
        E2B_API_KEY: undefined,
      })
    })

    it('stays silent when no sandbox provider is configured', () => {
      reportSandboxConfiguration()

      expect(capabilityLogger.warn).not.toHaveBeenCalled()
    })

    it('names the Trigger.dev conflict when Kubernetes sandboxes run with TRIGGER_DEV_ENABLED', () => {
      setEnv({
        SANDBOX_PROVIDER: 'kubernetes',
        SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
        TRIGGER_DEV_ENABLED: 'true',
      })

      reportSandboxConfiguration()

      expect(capabilityLogger.warn).toHaveBeenCalledTimes(1)
      expect(capabilityLogger.warn.mock.calls[0]?.[0]).toContain('provider is misconfigured')
      expect(capabilityLogger.warn.mock.calls[0]?.[1]).toMatchObject({
        error: expect.stringContaining('TRIGGER_DEV_ENABLED'),
      })
    })

    it('names the missing field of a half-configured provider', () => {
      setEnv({ SANDBOX_PROVIDER: 'daytona', DAYTONA_API_KEY: 'daytona-key' })

      reportSandboxConfiguration()

      expect(capabilityLogger.warn.mock.calls[0]?.[1]).toMatchObject({
        error: expect.stringContaining('DAYTONA_FUNCTION_SNAPSHOT_ID'),
      })
    })
  })
})
