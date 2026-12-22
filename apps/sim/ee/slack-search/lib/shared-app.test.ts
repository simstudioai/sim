import { db } from '@sim/db'
import { slackApp, slackSearchInstallation } from '@sim/db/schema'
import { queueTableRows, resetDbChainMock } from '@sim/testing'
import { setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { mockEnvObject } from '@sim/testing/mocks/env.mock'
import { featureFlagsMock, featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

import { findSharedSlackSearchInstallation } from '@/ee/slack-search/lib/shared-app'

const m = {
  flag: featureFlagsMockFns.mockIsFeatureEnabled,
}

beforeEach(() => {
  resetDbChainMock()
  setEnvFlags({ isHosted: true })
  Object.assign(mockEnvObject, {
    SLACK_SEARCH_APP_ID: 'A1',
    SLACK_SEARCH_CLIENT_ID: 'client',
    SLACK_SEARCH_CLIENT_SECRET: 'secret',
    SLACK_SEARCH_SIGNING_SECRET: 'signing',
  })
  m.flag.mockResolvedValue(true)
})
describe('shared Slack installation lookup', () => {
  it('finds nothing for an organization outside the rollout', async () => {
    m.flag.mockResolvedValue(false)
    await expect(findSharedSlackSearchInstallation('other-org')).resolves.toBeNull()
    expect(db.select).not.toHaveBeenCalled()
  })
  it('rejects ambiguous organization installations', async () => {
    queueTableRows(slackApp, [{ id: 'A1', kind: 'shared', organizationId: null }])
    queueTableRows(slackSearchInstallation, [{ id: 'one' }, { id: 'two' }])
    await expect(findSharedSlackSearchInstallation('org')).rejects.toThrow('single Slack workspace')
  })
})
