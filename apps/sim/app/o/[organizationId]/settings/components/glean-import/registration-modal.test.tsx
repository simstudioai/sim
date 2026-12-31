/** @vitest-environment jsdom */

import { act } from 'react'
import { ToastProvider } from '@sim/emcn'
import { jsonResponse } from '@sim/testing/helpers/http'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RegistrationModal } from '@/app/o/[organizationId]/settings/components/glean-import/registration-modal'

const URL_ONLY = { connectorId: 'glean', url: 'https://fixture-be.glean.com/mcp/default' }
const NOW = '2026-05-31T00:00:00Z'
const ACCOUNTS = {
  id: 'group-1',
  publicId: 'public-group-1',
  workspaceId: null,
  organizationId: 'org-1',
  name: 'Accounts',
  description: null,
  options: [],
  mcpServers: [],
  status: 'active',
  createdAt: NOW,
  updatedAt: NOW,
}
const GLEAN = {
  id: 'glean-server',
  name: 'Glean',
  description: null,
  authType: 'oauth',
  enabled: true,
  managedConnectorId: 'glean',
}

let root: Root
let client: QueryClient
let onClose: ReturnType<typeof vi.fn<() => void>>
let setups: unknown[]
let answerSetup: () => Response

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  setups = []
  answerSetup = () => jsonResponse({ mcpServer: GLEAN })
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const request = `${init.method} ${path}`
    if (request === 'POST /api/organizations/org-1/connected-accounts')
      return jsonResponse({ credentialGroup: ACCOUNTS })
    if (request !== 'POST /api/organizations/org-1/connected-accounts/mcp-providers')
      throw new Error(`Unexpected request: ${request}`)
    setups.push(JSON.parse(String(init.body)))
    return answerSetup()
  })
  onClose = vi.fn<() => void>()
  client = new QueryClient()
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <RegistrationModal organizationId='org-1' onClose={onClose} />
        </ToastProvider>
      </QueryClientProvider>
    )
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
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

it('sets up Glean with only its MCP URL', async () => {
  expect(button('Set up').disabled).toBe(true)
  await type('MCP URL', URL_ONLY.url)
  await click('Set up')
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(setups).toEqual([URL_ONLY])
})

it('stays open when Glean refuses, for a whole client of their own', async () => {
  answerSetup = () => jsonResponse({ error: 'Refused' }, 400)
  await type('MCP URL', URL_ONLY.url)
  await click('Set up')
  await vi.waitFor(() => expect(button('Set up').disabled).toBe(false))
  expect(setups).toEqual([URL_ONLY])
  expect(onClose).not.toHaveBeenCalled()

  answerSetup = () => jsonResponse({ mcpServer: GLEAN })
  await click('Use your own OAuth client')
  await type('OAuth client ID', 'own-client')
  expect(button('Set up').disabled).toBe(true)
  await type('OAuth client secret', 'own-secret')
  await click('Set up')
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(setups[1]).toEqual({
    ...URL_ONLY,
    oauthClientId: 'own-client',
    oauthClientSecret: 'own-secret',
  })
})

it('forgets a client of their own once its section is closed', async () => {
  await type('MCP URL', URL_ONLY.url)
  await click('Use your own OAuth client')
  await type('OAuth client ID', 'own-client')
  await type('OAuth client secret', 'own-secret')
  await click('Use your own OAuth client')
  await click('Set up')
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(setups).toEqual([URL_ONLY])
})
