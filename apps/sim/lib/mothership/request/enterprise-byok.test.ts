import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import {
  billingSubscriptionMock,
  billingSubscriptionMockFns,
} from '@sim/testing/mocks/billing-subscription.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)
vi.mock('@/lib/billing/core/subscription', () => billingSubscriptionMock)

import { resolveEnterpriseByokKey } from '@/lib/mothership/request/enterprise-byok'

describe('resolveEnterpriseByokKey', () => {
  beforeEach(() => {
    apiKeyByokMockFns.mockGetBYOKKey.mockResolvedValue({ apiKey: 'workspace-key' })
    /** Every workspace counts as Enterprise where billing is off. */
    billingSubscriptionMockFns.mockIsWorkspaceOnEnterprisePlan.mockResolvedValue(true)
  })

  afterEach(resetEnvFlagsMock)

  it("sends an Enterprise workspace's key with its Chat requests on hosted Sim", async () => {
    setEnvFlags({ isHosted: true })
    await expect(resolveEnterpriseByokKey('workspace')).resolves.toBe('workspace-key')
  })

  it('never sends a saved key to the Mothership from self-hosted Sim', async () => {
    setEnvFlags({ isHosted: false })
    await expect(resolveEnterpriseByokKey('workspace')).resolves.toBeNull()
  })
})
