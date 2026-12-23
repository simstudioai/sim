import { createMockDeploymentShape } from '@sim/testing/mocks'
import { describe, expect, it } from 'vitest'
import { getOrganizationSettingsFeatures } from '@/components/settings/navigation'
import { organizationSurfaceSettingsNavigation } from '@/app/o/[organizationId]/settings/navigation'

describe('organization surface settings navigation', () => {
  it('lists personal API keys under Personal for a member', () => {
    const items = organizationSurfaceSettingsNavigation(
      false,
      getOrganizationSettingsFeatures(
        true,
        createMockDeploymentShape({ hosted: true, billingEnabled: true })
      ),
      { connectedAccounts: false, search: false, meetings: false, gleanImport: false },
      false
    )
    expect(items).toContainEqual(
      expect.objectContaining({ id: 'personal-api-keys', group: 'account' })
    )
  })
})
