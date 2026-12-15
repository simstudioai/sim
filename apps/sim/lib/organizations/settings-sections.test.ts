import { describe, expect, it } from 'vitest'
import { organizationSurfaceSettingsNavigation } from '@/lib/organizations/settings-sections'
import type { OrganizationSettingsFeatures } from '@/lib/settings/section-availability'

const enterprise: OrganizationSettingsFeatures = {
  billingEnabled: true,
  hasEnterprisePlan: true,
  governanceActive: true,
  hosted: true,
  selfHosted: {},
  personal: false,
}

describe('organization settings navigation', () => {
  it('keeps both setup pages hidden from non-admins when Search is disabled', () => {
    const sections = organizationSurfaceSettingsNavigation(
      false,
      enterprise,
      { connectedAccounts: true, search: false, meetings: false },
      false
    )
    expect(sections).not.toContain('connected-accounts')
    expect(sections).not.toContain('integrations')
  })
})
