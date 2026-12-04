/** @vitest-environment jsdom */
import { act } from 'react'
import {
  organizationAccountsQueriesMock,
  organizationAccountsQueriesMockFns,
} from '@sim/testing/mocks/organization-accounts-queries.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrganizationAccountWorkspaceAccess } from '@/lib/api/contracts/organization-accounts'

vi.mock('@/hooks/queries/organization-accounts', () => organizationAccountsQueriesMock)

import { OrganizationWorkspaceGrantModal } from '@/ee/credential-groups/components/organization-workspace-grant-modal'

describe('workspace integration grant editor', () => {
  let root: Root
  let container: HTMLDivElement
  const save = vi.fn()
  const close = vi.fn()
  const remove = vi.fn()
  const credentialTypes = [
    { id: 'oauth:gmail', label: 'Gmail' },
    { id: 'oauth:google-calendar', label: 'Google Calendar' },
  ] satisfies OrganizationAccountWorkspaceAccess['credentialTypes']

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    organizationAccountsQueriesMockFns.mockUseOrganizationAccountWorkspaceSearch.mockReturnValue({
      data: { workspaces: [{ id: 'finance', name: 'Finance' }] },
      error: null,
      isPending: false,
      isPlaceholderData: false,
    })
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  async function render(
    access: OrganizationAccountWorkspaceAccess['grants'][number]['access'] | null = { mode: 'all' },
    disabled = false
  ) {
    await act(async () =>
      root.render(
        <OrganizationWorkspaceGrantModal
          {...(access
            ? ({
                mode: 'edit',
                grant: { workspaceId: 'finance', access },
                workspaceName: 'Finance',
                onRemove: remove,
              } as const)
            : ({ mode: 'create', organizationId: 'org-1', hasGrants: true } as const))}
          credentialTypes={credentialTypes}
          disabled={disabled}
          onSave={save}
          onClose={close}
        />
      )
    )
  }
  function button(label: string) {
    const result = [...document.querySelectorAll('button')].find(
      (element) => element.textContent === label
    )
    if (!result) throw new Error(`Missing ${label} button`)
    return result
  }
  function integrationOption(label: string) {
    const result = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent === label
    )
    if (!result) throw new Error(`Missing ${label} option`)
    return result
  }
  async function openIntegrations() {
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Integrations"]')
    expect(trigger).not.toBeNull()
    await act(async () =>
      trigger?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    )
  }
  async function closeIntegrations() {
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    )
  }
  async function click(label: string) {
    await act(async () => button(label).click())
  }
  async function selectWorkspace() {
    const trigger = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Workspace"]')
    expect(trigger).not.toBeNull()
    await act(async () => trigger?.click())
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (element) => element.textContent === 'Finance'
    )
    expect(option).toBeDefined()
    await act(async () =>
      option?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    )
  }

  it('searches workspaces only once the picker is opened', async () => {
    const search = organizationAccountsQueriesMockFns.mockUseOrganizationAccountWorkspaceSearch
    await render(null)
    expect(search).not.toHaveBeenCalledWith('org-1', '', { enabled: true })
    await selectWorkspace()
    expect(search).toHaveBeenCalledWith('org-1', '', { enabled: true })
  })

  it('hides earlier matches when a refetch fails', async () => {
    organizationAccountsQueriesMockFns.mockUseOrganizationAccountWorkspaceSearch.mockReturnValue({
      data: { workspaces: [{ id: 'finance', name: 'Finance' }] },
      error: new Error('Search failed'),
      isPending: false,
      isPlaceholderData: false,
      isRefetchError: true,
    })
    await render(null)
    const trigger = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Workspace"]')
    await act(async () => trigger?.click())
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)
  })

  it('allows explicitly granting all current and future integrations', async () => {
    await render(null)
    await selectWorkspace()
    await openIntegrations()
    await act(async () => integrationOption('All integrations').click())
    await closeIntegrations()
    expect(document.body.textContent).toContain('Includes integrations added in the future.')
    await click('Add workspace')
    expect(save).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'finance',
      access: { mode: 'all' },
    })
  })

  it('narrows broad access when a specific integration is selected', async () => {
    await render()
    await openIntegrations()
    expect(document.querySelector('[role="menuitem"]')?.textContent).toBe('All integrations')
    await act(async () => integrationOption('Gmail').click())
    await closeIntegrations()
    await click('Save access')
    expect(save).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'finance',
      access: { mode: 'selected', credentialTypes: ['oauth:gmail'] },
    })
  })

  it('does not implicitly grant future integrations when every individual integration is selected', async () => {
    await render({ mode: 'selected', credentialTypes: ['oauth:gmail'] })
    await openIntegrations()
    await act(async () => integrationOption('Google Calendar').click())
    await closeIntegrations()
    await click('Save access')
    expect(save).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'finance',
      access: { mode: 'selected', credentialTypes: ['oauth:gmail', 'oauth:google-calendar'] },
    })
  })

  it('replaces individual selections with an explicit all-integration grant', async () => {
    await render({ mode: 'selected', credentialTypes: ['oauth:gmail'] })
    await openIntegrations()
    await act(async () => integrationOption('All integrations').click())
    await closeIntegrations()
    await click('Save access')
    expect(save).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'finance',
      access: { mode: 'all' },
    })
  })
})
