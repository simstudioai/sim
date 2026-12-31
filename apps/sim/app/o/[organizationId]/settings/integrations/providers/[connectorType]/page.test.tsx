import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { simSearchConnectorsMock } from '@sim/testing/mocks/sim-search-connectors.mock'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ authorize: vi.fn() }))
vi.mock('@/lib/settings/application/organization-section-access', () => ({
  authorizeOrganizationSettingsSection: mocks.authorize,
}))
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/knowledge/connectors/search-connectors', () => ({
  ...simSearchConnectorsMock,
  SEARCH_SOURCE_TYPES: [
    ['jira', { name: 'Jira' }],
    ['confluence', { name: 'Confluence' }],
  ],
}))
vi.mock(
  '@/app/o/[organizationId]/settings/integrations/providers/[connectorType]/provider-detail',
  () => ({ OrganizationProviderDetail: () => null })
)
vi.mock('@/app/workspace/[workspaceId]/settings/components/settings-empty-state', () => ({
  SettingsEmptyState: () => null,
}))

import OrganizationProviderPage from '@/app/o/[organizationId]/settings/integrations/providers/[connectorType]/page'

const mockRedirect = nextNavigationMockFns.mockRedirect
const mockGetSession = authMockFns.mockGetSession

beforeEach(() => {
  mockGetSession.mockResolvedValue({ user: { id: 'admin-1' } })
  mocks.authorize.mockResolvedValue(true)
})

it('authorizes organization settings before redirecting a legacy link', async () => {
  mocks.authorize.mockResolvedValue(false)
  await expect(
    OrganizationProviderPage({
      params: Promise.resolve({ organizationId: 'org-1', connectorType: 'jira' }),
      searchParams: Promise.resolve({ view: 'accounts' }),
    })
  ).rejects.toThrow('NEXT_NOT_FOUND')
  expect(mockRedirect).not.toHaveBeenCalled()
})
