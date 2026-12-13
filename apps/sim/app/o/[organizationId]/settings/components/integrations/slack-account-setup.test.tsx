/** @vitest-environment jsdom */
import { act } from 'react'
import {
  organizationAccountsQueriesMock,
  organizationAccountsQueriesMockFns,
} from '@sim/testing/mocks/organization-accounts-queries.mock'
import {
  organizationProviderMock,
  organizationProviderMockFns,
} from '@sim/testing/mocks/organization-provider.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ensure: vi.fn(),
  modal: vi.fn(),
  setProvider: vi.fn(),
  setReturnSource: vi.fn(),
  setSelectedType: vi.fn(),
}))
vi.mock('nuqs', () => ({
  useQueryState: (key: string) => {
    if (key === 'connectedAccounts') return ['slack', mocks.setProvider]
    if (key === 'search-setup') return ['slack', mocks.setReturnSource]
    if (key === 'addConnector') return [null, mocks.setSelectedType]
    throw new Error(`Unexpected query key: ${key}`)
  },
}))
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)
vi.mock('@/hooks/queries/organization-accounts', () => organizationAccountsQueriesMock)
vi.mock('@/ee/credential-groups/components/slack-managed-users-modal', () => ({
  SlackManagedUsersModal: mocks.modal,
}))

import { OrganizationSlackAccountSetup } from '@/app/o/[organizationId]/settings/components/integrations/slack-account-setup'

const mockUseOrganizationContext = organizationProviderMockFns.mockUseOrganizationContext
const mockUseOrganizationAccounts = organizationAccountsQueriesMockFns.mockUseOrganizationAccounts
const mockUseEnsureOrganizationAccounts =
  organizationAccountsQueriesMockFns.mockUseEnsureOrganizationAccounts

describe('organization Slack setup continuation', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    mockUseOrganizationContext.mockReturnValue({
      organization: { id: 'org-a' },
      viewer: { isAdmin: true },
    })
    mockUseOrganizationAccounts.mockReturnValue({
      isSuccess: true,
      data: { credentialGroup: null },
      error: null,
    })
    mockUseEnsureOrganizationAccounts.mockReturnValue({
      mutate: mocks.ensure,
      isIdle: true,
      isPending: false,
      error: null,
    })
    mocks.modal.mockReturnValue(null)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  async function render() {
    await act(async () => root.render(<OrganizationSlackAccountSetup />))
  }

  it('prepares a missing container without asking the admin to make an extra choice', async () => {
    await render()
    expect(mocks.ensure).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-a' })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(mocks.modal).not.toHaveBeenCalled()
    mockUseEnsureOrganizationAccounts.mockReturnValue({
      mutate: mocks.ensure,
      isIdle: false,
      isPending: true,
    })
    await render()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(mocks.ensure).toHaveBeenCalledOnce()
    mockUseEnsureOrganizationAccounts.mockReturnValue({
      mutate: mocks.ensure,
      isIdle: false,
      isPending: false,
      data: { credentialGroup: { id: 'group-a', organizationId: 'org-a', options: [] } },
    })
    await render()
    expect(mocks.modal).toHaveBeenCalledWith(
      expect.objectContaining({ credentialGroupId: 'group-a' }),
      undefined
    )
  })

  it('does not open a temporary modal while discovering accounts', async () => {
    mockUseOrganizationAccounts.mockReturnValue({ isSuccess: false, isPending: true })
    await render()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(mocks.ensure).not.toHaveBeenCalled()
    expect(mocks.modal).not.toHaveBeenCalled()
  })

  it('does not prepare accounts or open admin setup for an ordinary member', async () => {
    mockUseOrganizationContext.mockReturnValue({
      organization: { id: 'org-a' },
      viewer: { isAdmin: false },
    })
    await render()
    expect(mocks.ensure).not.toHaveBeenCalled()
    expect(mocks.modal).not.toHaveBeenCalled()
    expect(mockUseOrganizationAccounts).toHaveBeenCalledWith(undefined)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('does not adopt a prepared container from another organization', async () => {
    mockUseEnsureOrganizationAccounts.mockReturnValue({
      mutate: mocks.ensure,
      data: { credentialGroup: { id: 'foreign-group', organizationId: 'org-b', options: [] } },
      isIdle: true,
    })
    await render()
    expect(mocks.modal).not.toHaveBeenCalled()
    expect(mocks.ensure).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-a' })
  })
})
