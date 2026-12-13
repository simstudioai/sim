import { resetEnvFlagsMock, resetEnvMock, setEnv, setEnvFlags } from '@sim/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { buildChatDeploymentUrl } from '@/lib/chat-deployments/urls'

describe('buildChatDeploymentUrl', () => {
  afterEach(() => {
    resetEnvMock()
    resetEnvFlagsMock()
  })

  /**
   * `getBaseUrl` throws when the variable is unset, so a self-host missing it
   * would otherwise fail every chat read and update with a `500` — where the
   * derivation this consolidated already fell back instead.
   */
  it('falls back instead of throwing when NEXT_PUBLIC_APP_URL is unset', () => {
    setEnv({ NEXT_PUBLIC_APP_URL: undefined })
    setEnvFlags({ isDev: true })

    expect(buildChatDeploymentUrl('support')).toBe('http://localhost:3000/chat/support')
  })
})
