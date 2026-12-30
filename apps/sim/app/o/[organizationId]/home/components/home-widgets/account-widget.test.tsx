/** @vitest-environment jsdom */

import { act } from 'react'
import { organizationAccountsQueriesMock } from '@sim/testing/mocks/organization-accounts-queries.mock'
import { organizationProviderMock } from '@sim/testing/mocks/organization-provider.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/hooks/queries/organization-accounts', () => organizationAccountsQueriesMock)
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)
vi.mock('@/hooks/queries/search-integrations', () => ({ useSearchIntegrations: vi.fn() }))

import { AccountWidgetFrame } from '@/app/o/[organizationId]/home/components/home-widgets/account-widget'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

it('offers Try again when the read succeeds but every provider was unreachable', async () => {
  const refetch = vi.fn()
  await act(async () =>
    root.render(
      <AccountWidgetFrame
        label='Email'
        noun='email'
        connection={{
          targets: [],
          credentialIds: ['cred-1'],
          providers: [],
          reconnectIds: new Set(),
          connected: true,
        }}
        read={{
          isPending: false,
          isError: false,
          isRetrying: false,
          accounts: [{ credentialId: 'cred-1', displayName: 'Gmail', state: 'unavailable' }],
          refetch,
        }}
        emptyLabel='No mail in your inbox'
        onHide={vi.fn()}
      >
        {null}
      </AccountWidgetFrame>
    )
  )
  const retry = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Try again')
  )
  await act(async () => retry?.click())
  expect(refetch).toHaveBeenCalledTimes(1)
})
