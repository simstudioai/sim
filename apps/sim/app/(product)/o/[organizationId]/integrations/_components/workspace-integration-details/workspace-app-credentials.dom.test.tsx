/**
 * @vitest-environment jsdom
 *
 * An app whose saved credential is a pasted token (Fireflies, Apollo, Intercom…) connects from its
 * workspace page. Failure modes: the page filters the token method out, so the app cannot be
 * connected here; and the dialog submits something other than the descriptor's fields, so the
 * server's token verification never sees the key. An AWS app lists its AWS setup, and a saved AWS
 * credential reconnects in place rather than through OAuth, with no secret prefilled. An app the
 * catalog lists no connection for (1Password) still takes an API key, saved as a workspace secret
 * under the app's name: the method missing, the value never reaching the workspace's secrets (a
 * credential row with nothing behind it), a name another secret already holds overwriting that
 * secret's value, and a name no secret can carry being written before it is refused.
 */
import { act } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { authClientMock } from '@sim/testing/mocks/auth-client.mock'
import { stubResizeObserver } from '@sim/testing/mocks/browser-apis.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/auth/client', () => authClientMock)

import type { WorkspaceAppDetail } from '@/app/(product)/_lib/integrations/workspace-catalog'
import {
  useWorkspaceAppCredentials,
  WorkspaceAppDialogs,
} from '@/app/(product)/o/[organizationId]/integrations/_components/workspace-integration-details/workspace-app-credentials'

const WORKSPACE = { id: '3f0c7a52-1b6e-4d2a-9c8f-5e7d1a2b3c4d', name: 'Acme' }
const PROVIDER = 'fireflies-service-account'
/** The Fireflies descriptor's one field, which the server verifies as `apiToken`. */
const API_KEY_FIELD = 'API key'

/** Fireflies as the catalog projects it: its one method is the token service account. */
const FIREFLIES: WorkspaceAppDetail = {
  id: 'fireflies',
  type: 'fireflies_v3',
  slug: 'fireflies',
  name: 'Fireflies',
  description: 'Meeting transcripts',
  category: 'Productivity',
  docsUrl: 'https://docs.sim.test/fireflies',
  access: 'available',
  credentialProviders: [PROVIDER],
  connections: [
    {
      id: PROVIDER,
      kind: 'service_account',
      label: 'Add API key',
      providerId: PROVIDER,
      setup: 'fields',
    },
  ],
  instanceLabels: {},
  example: '',
  skills: [],
  templates: [],
}

let container: HTMLDivElement
let root: Root
let created: unknown[]
/** Every write the page sends, in order, so a refused save can prove it sent none. */
let writes: { method: string; path: string; body: unknown }[]
/** The workspace's credentials as the list read answers. */
let listed: unknown[]
let page: ReturnType<typeof useWorkspaceAppCredentials> | undefined

beforeEach(() => {
  stubResizeObserver()
  // jsdom has no modal dialog API; the product dialog is a native <dialog>.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false
  }
  Element.prototype.checkVisibility = () => true
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  created = []
  writes = []
  listed = []
  page = undefined
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'https://sim.test')
      const method = init?.method ?? 'GET'
      if (method !== 'GET')
        writes.push({ method, path: url.pathname, body: JSON.parse(String(init?.body ?? 'null')) })
      if (url.pathname === `/api/workspaces/${WORKSPACE.id}/environment` && method === 'PUT')
        return Response.json({ success: true })
      if (url.pathname === '/api/credentials' && method === 'POST') {
        const body = JSON.parse(String(init?.body))
        created.push(body)
        return Response.json({
          credential: {
            id: 'cred-new',
            workspaceId: WORKSPACE.id,
            type: 'service_account',
            displayName: 'Fireflies',
            description: null,
            unredacted: false,
            providerId: PROVIDER,
            accountId: null,
            envKey: null,
            envOwnerUserId: null,
            createdBy: 'viewer',
            createdAt: '2026-11-10T00:00:00.000Z',
            updatedAt: '2026-11-10T00:00:00.000Z',
          },
        })
      }
      return Response.json({ credentials: listed })
    })
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function settle() {
  for (let round = 0; round < 5; round++) await act(flushMacrotask)
}

function WorkspacePage() {
  page = useWorkspaceAppCredentials(
    { app: FIREFLIES, workspace: WORKSPACE, credentials: [], canAddSecret: true },
    null
  )
  return <WorkspaceAppDialogs app={FIREFLIES} workspaceId={WORKSPACE.id} dialogs={page.dialogs} />
}

function fieldIn(dialog: Element, label: string) {
  const labelled = [...dialog.querySelectorAll('label')].find(
    (item) => item.textContent?.trim() === label
  )
  const control = labelled?.htmlFor
    ? dialog.querySelector(`#${CSS.escape(labelled.htmlFor)}`)
    : labelled?.querySelector('input')
  if (!(control instanceof HTMLInputElement)) throw new Error(`No ${label} field`)
  return control
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it("offers a token app's connect method and submits the descriptor's fields", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <WorkspacePage />
      </QueryClientProvider>
    )
  )
  await settle()

  const method = page?.methods.find((entry) => entry.id === PROVIDER)
  expect(method).toBeDefined()
  act(() => method?.onSelect())
  await settle()

  const dialog = document.body.querySelector('dialog[open]')
  if (!dialog) throw new Error('The connect dialog did not open')
  type(fieldIn(dialog, API_KEY_FIELD), ' ff-secret ')
  const confirm = [...dialog.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Add API key'
  )
  if (!confirm) throw new Error('The dialog offers no way to add the key')
  act(() => confirm.click())
  await settle()

  expect(created).toEqual([
    {
      workspaceId: WORKSPACE.id,
      type: 'service_account',
      providerId: PROVIDER,
      apiToken: 'ff-secret',
    },
  ])
})

/** S3 as the catalog projects it: its one method is the AWS configuration, keyless included. */
const S3: WorkspaceAppDetail = {
  ...FIREFLIES,
  id: 's3',
  type: 's3_v2',
  slug: 's3',
  name: 'S3',
  credentialProviders: ['aws-service-account'],
  connections: [
    {
      id: 'aws-service-account',
      kind: 'service_account',
      label: 'Add AWS credential',
      providerId: 'aws-service-account',
      setup: 'fields',
    },
  ],
}

const AWS_CREDENTIAL = {
  id: 'cred-aws',
  workspaceId: WORKSPACE.id,
  type: 'service_account' as const,
  displayName: 'Prod role',
  description: 'Reads the reports bucket',
  unredacted: false,
  providerId: 'aws-service-account',
  accountId: null,
  envKey: null,
  envOwnerUserId: null,
  createdBy: 'viewer',
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
}

it('offers the AWS setup on an AWS app and reconnects its saved credential in place', async () => {
  function AwsPage() {
    page = useWorkspaceAppCredentials(
      { app: S3, workspace: WORKSPACE, credentials: [AWS_CREDENTIAL], canAddSecret: true },
      AWS_CREDENTIAL.id
    )
    return <WorkspaceAppDialogs app={S3} workspaceId={WORKSPACE.id} dialogs={page.dialogs} />
  }
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AwsPage />
      </QueryClientProvider>
    )
  )
  await settle()

  expect(page?.methods.map((method) => method.label)).toEqual(['Add AWS credential'])
  const connected = page?.credentials?.find((credential) => credential.id === AWS_CREDENTIAL.id)
  expect(connected?.canReconnect).toBe(true)
  if (!connected) throw new Error('The AWS credential is not listed')
  act(() => page?.reconnect(connected))
  await settle()

  const dialog = document.body.querySelector('dialog[open]')
  expect(dialog?.textContent).toContain('Reconnect AWS credential')
  expect(fieldIn(dialog as Element, 'Secret access key').value).toBe('')
  expect(
    [...(dialog?.querySelectorAll('input') ?? [])].some((input) => input.value === 'Prod role')
  ).toBe(true)
})

/** 1Password as the catalog projects it: no OAuth, no service account, a key its blocks take. */
const ONEPASSWORD: WorkspaceAppDetail = {
  ...FIREFLIES,
  id: 'onepassword',
  type: 'onepassword',
  slug: '1password',
  name: '1Password',
  credentialProviders: [],
  connections: [],
}

/** A workspace secret as the credential list reads it. */
function secret(envKey: string) {
  return {
    ...AWS_CREDENTIAL,
    id: `cred-${envKey}`,
    type: 'env_workspace' as const,
    displayName: envKey,
    description: null,
    providerId: null,
    envKey,
    role: 'admin' as const,
    status: 'active' as const,
  }
}

async function openApiKeyDialog(credentials: ReturnType<typeof secret>[]) {
  listed = credentials
  function OnePasswordPage() {
    page = useWorkspaceAppCredentials(
      { app: ONEPASSWORD, workspace: WORKSPACE, credentials, canAddSecret: true },
      null
    )
    return (
      <WorkspaceAppDialogs app={ONEPASSWORD} workspaceId={WORKSPACE.id} dialogs={page.dialogs} />
    )
  }
  act(() =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <OnePasswordPage />
      </QueryClientProvider>
    )
  )
  await settle()
  expect(page?.methods.map((method) => method.label)).toEqual(['Add API key'])
  act(() => page?.methods[0]?.onSelect())
  await settle()
  const dialog = document.body.querySelector('dialog[open]')
  if (!dialog) throw new Error('The API key dialog did not open')
  return dialog
}

function confirmIn(dialog: Element, label: string) {
  const confirm = [...dialog.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === label
  )
  if (!confirm) throw new Error(`The dialog offers no ${label}`)
  act(() => confirm.click())
}

it("saves an app's API key as a workspace secret under the app's name, value included", async () => {
  const dialog = await openApiKeyDialog([secret('OPENAI_API_KEY')])
  expect(fieldIn(dialog, 'Name').value).toBe('ONEPASSWORD_API_KEY')
  type(fieldIn(dialog, 'Value'), 'ops_secret')
  confirmIn(dialog, 'Add API key')
  await settle()

  expect(writes).toEqual([
    {
      method: 'PUT',
      path: `/api/workspaces/${WORKSPACE.id}/environment`,
      body: { variables: { ONEPASSWORD_API_KEY: 'ops_secret' } },
    },
    {
      method: 'POST',
      path: '/api/credentials',
      body: { workspaceId: WORKSPACE.id, type: 'env_workspace', envKey: 'ONEPASSWORD_API_KEY' },
    },
  ])
})

it("refuses a name another workspace secret holds, leaving that secret's value alone", async () => {
  const dialog = await openApiKeyDialog([secret('ONEPASSWORD_API_KEY')])
  type(fieldIn(dialog, 'Value'), 'ops_replacement')
  confirmIn(dialog, 'Add API key')
  await settle()

  expect(writes).toEqual([])
  expect(document.body.querySelector('dialog[open]')).not.toBeNull()
})

it('refuses a name no secret can carry before writing anything', async () => {
  const dialog = await openApiKeyDialog([])
  type(fieldIn(dialog, 'Name'), 'ONEPASSWORD KEY')
  type(fieldIn(dialog, 'Value'), 'ops_secret')
  confirmIn(dialog, 'Add API key')
  await settle()

  expect(writes).toEqual([])
  expect(document.body.querySelector('dialog[open]')).not.toBeNull()
})
