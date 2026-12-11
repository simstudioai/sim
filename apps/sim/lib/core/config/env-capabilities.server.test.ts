import { resetEnvMock, setEnv } from '@sim/testing'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  getSelectedSandboxProviderId,
  inspectConfiguredOAuthClient,
  requireConfiguredOAuthClient,
} from '@/lib/core/config/env-capabilities.server'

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
      BOXD_API_KEY: undefined,
      BOXD_FUNCTION_SNAPSHOT: undefined,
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

  it('selects a sandbox adapter without requiring a Function base', () => {
    setEnv({ SANDBOX_PROVIDER: 'daytona', DAYTONA_API_KEY: 'daytona-key' })

    expect(getSelectedSandboxProviderId()).toBe('daytona')
  })

  it('selects the boxd adapter without requiring a Function base', () => {
    setEnv({ SANDBOX_PROVIDER: 'boxd', BOXD_API_KEY: 'boxd-key' })

    expect(getSelectedSandboxProviderId()).toBe('boxd')
  })

  it('rejects an unknown sandbox provider during selection', () => {
    setEnv({ SANDBOX_PROVIDER: 'modal' })

    expect(() => getSelectedSandboxProviderId()).toThrow(
      'Unknown SANDBOX_PROVIDER "modal". Expected one of: e2b, daytona, kubernetes, boxd'
    )
  })
})
