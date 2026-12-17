/** @vitest-environment jsdom */

import { act } from 'react'
import {
  organizationAccountsQueriesMock,
  organizationAccountsQueriesMockFns,
} from '@sim/testing/mocks/organization-accounts-queries.mock'
import { createMutationResultMock } from '@sim/testing/mocks/react-query.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/hooks/queries/organization-accounts', () => organizationAccountsQueriesMock)

import { RegistrationModal } from '@/app/o/[organizationId]/settings/components/glean-import/registration-modal'

const URL = 'https://fixture-be.glean.com/mcp/default'

let root: Root
let register: ReturnType<typeof vi.fn>

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  register = vi.fn()
  const accounts = organizationAccountsQueriesMockFns
  accounts.mockUseEnsureOrganizationAccounts.mockReturnValue({
    ...createMutationResultMock(),
    mutate: (_input: unknown, { onSuccess }: { onSuccess: () => void }) => onSuccess(),
  })
  accounts.mockUseAddOrganizationAccountMcpProvider.mockReturnValue({
    ...createMutationResultMock(),
    mutate: register,
  })
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(<RegistrationModal organizationId='org-1' onClose={() => {}} />)
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
})

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(
    (each) => each.textContent?.trim() === name
  )
  if (!found) throw new Error(`No button "${name}"`)
  return found
}

const click = (name: string) => act(async () => button(name).click())

async function type(label: string, value: string) {
  const title = [...document.querySelectorAll('label')].find((each) =>
    each.textContent?.startsWith(label)
  )
  const input = title && document.getElementById(title.htmlFor)
  if (!(input instanceof HTMLInputElement)) throw new Error(`No field "${label}"`)
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, 'value', value, input)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('needs only the MCP URL', async () => {
  expect(button('Set up').disabled).toBe(true)
  await type('MCP URL', URL)
  await click('Set up')
  expect(register.mock.calls[0][0]).toEqual({
    organizationId: 'org-1',
    connectorId: 'glean',
    url: URL,
  })
})

it('sends a whole client of their own, and forgets it once its section is closed', async () => {
  await type('MCP URL', URL)
  await click('Use your own OAuth client')
  await type('OAuth client ID', 'own-client')
  expect(button('Set up').disabled).toBe(true)
  await type('OAuth client secret', 'own-secret')
  await click('Set up')
  expect(register.mock.calls[0][0]).toMatchObject({
    oauthClientId: 'own-client',
    oauthClientSecret: 'own-secret',
  })

  await click('Use your own OAuth client')
  await click('Use your own OAuth client')
  expect(button('Set up').disabled).toBe(true)
})
