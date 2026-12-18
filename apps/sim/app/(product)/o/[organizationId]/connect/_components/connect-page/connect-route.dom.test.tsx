/**
 * @vitest-environment jsdom
 *
 * The live Integrations index over one workspace. Failure modes: a Connected section painted empty
 * before the workspace's credentials load, rather than joining above Available once they do; a Skills
 * tab offered with no workspace to hold a skill; tabs and secrets links the viewer's permission
 * group withholds in Settings (MCP tools, skills, the Secrets section) offered here anyway; the
 * MCPs tab listing servers Search manages for a connected account or managed connector as Connected,
 * or taking a hosted server out of Available because Search manages one at its address; and
 * Create skill, Connect MCP or Create credential offered to a read-only member, whom the server refuses;
 * an open skill mounting its own discard dialog beside the shell's, so leaving a draft stacks two;
 * and a workspace secret created here never listing in Credentials, opening anywhere but its own
 * page here, or losing the description typed with it.
 */
import { act } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { stubDialog, stubResizeObserver } from '@sim/testing/mocks/browser-apis.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/auth/client', () => authClientMock)

import { SettingsLeaveGuard } from '@/app/(product)/_components/session-state/settings-leave-guard'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/app/(product)/_lib/data/permission-policy'
import {
  requestSettingsLeave,
  useSettingsDirtyStore,
} from '@/app/(product)/_lib/data/settings-guard'
import type { WorkspaceApp } from '@/app/(product)/_lib/integrations/workspace-catalog'
import { SurfaceScopeProvider } from '@/app/(product)/_lib/surface-scope'
import { ConnectRoute } from '@/app/(product)/o/[organizationId]/connect/_components/connect-page/connect-route'
import type { ConnectWorkspaceScope } from '@/app/(product)/o/[organizationId]/connect/_components/workspace-directory/workspace-directory'

const WORKSPACE = { id: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f', name: 'Acme' }

const GMAIL: WorkspaceApp = {
  id: 'gmail',
  type: 'gmail_v2',
  slug: 'gmail',
  name: 'Gmail',
  description: 'Send and read Gmail messages',
  category: 'Email',
  docsUrl: 'https://docs.sim.test/gmail',
  access: 'available',
  credentialProviders: ['google-email'],
  connections: [],
  instanceLabels: {},
}

const IN_WORKSPACE: ConnectWorkspaceScope = {
  workspaces: [WORKSPACE],
  workspaceId: WORKSPACE.id,
  apps: [GMAIL],
  integrationsAllowed: true,
}

const GMAIL_CREDENTIAL = {
  id: 'cred-1',
  workspaceId: WORKSPACE.id,
  type: 'oauth',
  displayName: 'Support inbox',
  description: null,
  unredacted: false,
  providerId: 'google-email',
  accountId: null,
  envKey: null,
  envOwnerUserId: null,
  createdBy: 'viewer',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
}

function mcpServer(id: string, extra: Record<string, string> = {}) {
  return {
    id,
    workspaceId: WORKSPACE.id,
    name: id,
    transport: 'streamable-http',
    url: `https://${id}.example/mcp`,
    enabled: true,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...extra,
  }
}

/** A workspace secret, which no app's provider names. */
const SECRET_CREDENTIAL = {
  ...GMAIL_CREDENTIAL,
  id: 'cred-secret',
  type: 'env_workspace',
  displayName: 'OPENAI_KEY',
  providerId: null,
  envKey: 'OPENAI_KEY',
  role: 'admin',
  status: 'active',
}

let restrictions: Partial<typeof DEFAULT_PERMISSION_GROUP_CONFIG> = {}
let workspaceCredentials: unknown[] = [GMAIL_CREDENTIAL]
let writes: { method: string; path: string; body: unknown }[] = []
let credentialsHeld: Promise<void> = Promise.resolve()
let mcpServers: ReturnType<typeof mcpServer>[] = []
let viewerPermission: 'read' | 'write' | 'admin' = 'write'
let container: HTMLDivElement
let root: Root

async function respond(url: URL, init?: RequestInit) {
  const method = init?.method ?? 'GET'
  if (method !== 'GET') {
    writes.push({ method, path: url.pathname, body: JSON.parse(String(init?.body ?? 'null')) })
    if (url.pathname === '/api/credentials') return Response.json({ credential: SECRET_CREDENTIAL })
    return Response.json({ success: true })
  }
  if (url.pathname === '/api/permission-groups/user')
    return Response.json({
      permissionGroupId: null,
      groupName: null,
      config: { ...DEFAULT_PERMISSION_GROUP_CONFIG, ...restrictions },
      entitled: true,
      organizationId: 'org',
      isOrgAdmin: false,
    })
  if (url.pathname === '/api/credentials') {
    await credentialsHeld
    return Response.json({ credentials: workspaceCredentials })
  }
  if (url.pathname === `/api/credentials/${SECRET_CREDENTIAL.id}/members`)
    return Response.json({ members: [] })
  if (url.pathname === `/api/workspaces/${WORKSPACE.id}/host-context`)
    return Response.json({
      workspace: {
        id: WORKSPACE.id,
        name: WORKSPACE.name,
        workspaceMode: 'organization',
        billedAccountUserId: 'owner',
      },
      hostOrganizationId: 'org',
      ownerBilling: {
        plan: 'team',
        status: 'active',
        isPaid: true,
        isPro: false,
        isTeam: true,
        isEnterprise: false,
        isOrgScoped: true,
        organizationId: 'org',
        billingInterval: 'month',
        billingBlocked: false,
        billingBlockedReason: null,
      },
      viewer: {
        permission: viewerPermission,
        isHostOrganizationMember: true,
        isHostOrganizationAdmin: false,
      },
    })
  if (url.pathname === `/api/workspaces/${WORKSPACE.id}/permissions`)
    return Response.json({
      users: [],
      total: 0,
      viewer: { userId: 'viewer', isAdmin: false, permissionType: viewerPermission },
    })
  if (url.pathname === '/api/skills') return Response.json({ data: [] })
  if (url.pathname === '/api/mcp/servers')
    return Response.json({ success: true, data: { servers: mcpServers } })
  return Response.json({ error: 'Not found' }, { status: 404 })
}

beforeEach(() => {
  stubResizeObserver()
  stubDialog()
  Element.prototype.checkVisibility = () => true
  restrictions = {}
  workspaceCredentials = [GMAIL_CREDENTIAL]
  writes = []
  credentialsHeld = Promise.resolve()
  mcpServers = []
  viewerPermission = 'write'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      respond(
        new URL(String(input instanceof Request ? input.url : input), 'https://sim.test'),
        init
      )
    )
  )
  authClientMockFns.mockUseSession.mockReturnValue({
    data: { user: { id: 'viewer', name: 'Viewer', email: 'viewer@sim.test', image: null } },
    isPending: false,
    error: null,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useSettingsDirtyStore.getState().reset()
})

async function settle() {
  for (let round = 0; round < 6; round++) await act(flushMacrotask)
}

async function render(search: string, workspace: ConnectWorkspaceScope = IN_WORKSPACE) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <NuqsTestingAdapter searchParams={search}>
          <SurfaceScopeProvider routePrefix='/o/org'>
            <SettingsLeaveGuard />
            <ConnectRoute organizationId='org' member={false} workspace={workspace} />
          </SurfaceScopeProvider>
        </NuqsTestingAdapter>
      </QueryClientProvider>
    )
  )
  await settle()
}

/** The paths of the links in a labelled section or navigation. */
function linksIn(label: string) {
  const region = container.querySelector(`[aria-label="${label}"]`)
  return [...(region?.querySelectorAll('a[href]') ?? [])].map(
    (link) => new URL(link.getAttribute('href') ?? '', 'https://sim.test')
  )
}

function offeredTabs() {
  return [...container.querySelectorAll('a[href]')].flatMap((link) => {
    const tab = new URL(link.getAttribute('href') ?? '', 'https://sim.test').searchParams.get('tab')
    return tab ? [tab] : []
  })
}

it('holds Connected back until the workspace’s credentials load, then lists the app connected', async () => {
  let release = () => {}
  credentialsHeld = new Promise((resolve) => {
    release = resolve
  })
  await render('')
  expect(container.querySelector('section[aria-label="Connected"]')).toBeNull()

  release()
  await settle()
  expect(linksIn('Connected').map((url) => url.pathname)).toEqual(['/o/org/connect/gmail'])
  expect(linksIn('Available')).toEqual([])
})

it('offers no Skills or MCPs tab without a workspace', async () => {
  await render('', { workspaces: [], workspaceId: null, apps: [], integrationsAllowed: true })
  expect(offeredTabs()).not.toContain('skills')
  expect(offeredTabs()).not.toContain('mcps')
})

it('withholds the tabs and secret creation the viewer’s permission group withholds in Settings', async () => {
  restrictions = { disableMcpTools: true, disableSkills: true, hideSecretsTab: true }
  await render('?tab=credentials')
  expect(offeredTabs()).not.toContain('skills')
  expect(offeredTabs()).not.toContain('mcps')
  expect(buttonNamed('Create credential')).toBeUndefined()
})

it('offers the tabs and secret creation a permission group leaves open', async () => {
  await render('?tab=credentials')
  expect(offeredTabs()).toEqual(expect.arrayContaining(['skills', 'mcps']))
  expect(buttonNamed('Create credential')).toBeDefined()
})

it('lists only the workspace’s own MCP servers, not those Search manages', async () => {
  mcpServers = [
    mcpServer('own'),
    mcpServer('account', { credentialGroupId: 'group-1' }),
    {
      ...mcpServer('connector', { managedConnectorId: 'granola' }),
      url: 'https://mcp.granola.ai/mcp',
    },
  ]
  await render('?tab=mcps')
  expect(linksIn('Connected').map((url) => url.searchParams.get('resource'))).toEqual(['own'])
  expect(linksIn('Available').map((url) => url.searchParams.get('resource'))).toContain('granola')
})

function buttonNamed(name: string) {
  return [...container.querySelectorAll('button, a')].find(
    (element) => element.textContent?.trim() === name
  )
}

it('offers Create skill to a member who can write', async () => {
  await render('?tab=skills')
  expect(buttonNamed('Create skill')).toBeDefined()
})

it('offers Connect MCP to a member who can write', async () => {
  await render('?tab=mcps')
  expect(buttonNamed('Connect MCP')).toBeDefined()
})

it('offers no Create skill to a read-only member', async () => {
  viewerPermission = 'read'
  await render('?tab=skills')
  expect(offeredTabs()).toContain('skills')
  expect(buttonNamed('Create skill')).toBeUndefined()
})

it('offers no Connect MCP to a read-only member', async () => {
  viewerPermission = 'read'
  await render('?tab=mcps')
  expect(offeredTabs()).toContain('mcps')
  expect(buttonNamed('Connect MCP')).toBeUndefined()
})

it('offers no Create credential to a read-only member', async () => {
  viewerPermission = 'read'
  await render('?tab=credentials')
  expect(buttonNamed('Create credential')).toBeUndefined()
})

it('lists a workspace secret in Credentials and opens its page there', async () => {
  workspaceCredentials = [GMAIL_CREDENTIAL, SECRET_CREDENTIAL]
  await render('?tab=credentials')
  const link = linksIn('Standalone').find(
    (url) => url.searchParams.get('account') === 'cred-secret'
  )
  expect(link?.pathname).toBe('/o/org/connect')
  expect(link?.searchParams.get('tab')).toBe('credentials')

  act(() => root.unmount())
  root = createRoot(container)
  await render(`?tab=credentials&account=${SECRET_CREDENTIAL.id}`)
  const form = container.querySelector('form[aria-label="Credential details"]')
  expect(
    [...(form?.querySelectorAll('input') ?? [])].some((input) => input.value === 'OPENAI_KEY')
  ).toBe(true)
})

it('creates a secret from Credentials with its value and description', async () => {
  await render('?tab=credentials')
  const create = buttonNamed('Create credential')
  if (!(create instanceof HTMLButtonElement)) throw new Error('Create credential is not offered')
  act(() => create.click())
  await settle()
  const dialog = document.querySelector('dialog[open]')
  if (!dialog) throw new Error('The create dialog did not open')
  const fill = (label: string, value: string) => {
    const labelled = [...dialog.querySelectorAll('label')].find(
      (item) => item.textContent?.trim() === label
    )
    const control = labelled?.htmlFor
      ? dialog.querySelector(`#${CSS.escape(labelled.htmlFor)}`)
      : null
    if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement))
      throw new Error(`No ${label} field`)
    const prototype = Object.getPrototypeOf(control)
    act(() => {
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(control, value)
      control.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  fill('Name', 'OPENAI_KEY')
  fill('Value', 'sk-secret')
  fill('Description (optional)', 'Embeddings')
  const confirm = [...dialog.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Create credential'
  )
  act(() => confirm?.click())
  await settle()

  // One write: the value and its credential commit together.
  expect(writes).toEqual([
    {
      method: 'POST',
      path: '/api/credentials',
      body: {
        workspaceId: WORKSPACE.id,
        type: 'env_workspace',
        envKey: 'OPENAI_KEY',
        value: 'sk-secret',
        description: 'Embeddings',
      },
    },
  ])
})

it('opens a new skill read-only for a read-only member', async () => {
  viewerPermission = 'read'
  await render('?tab=skills&resource=new')
  expect(container.querySelector('form[aria-label="Skill details"]')).not.toBeNull()
  expect(buttonNamed('Create skill')).toBeUndefined()
})

it('opens a new skill editable for a member who can write', async () => {
  await render('?tab=skills&resource=new')
  expect(buttonNamed('Create skill')).toBeDefined()
})

it('asks once before leaving an unsaved skill, with the shell’s one discard dialog', async () => {
  await render('?tab=skills&resource=new')
  const name = container.querySelector<HTMLInputElement>('form[aria-label="Skill details"] input')
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(name, 'triage')
    name?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => requestSettingsLeave(() => undefined))
  const prompts = [...document.querySelectorAll('dialog[open]')].filter((dialog) =>
    dialog.textContent?.includes('Unsaved changes')
  )
  expect(prompts).toHaveLength(1)
})
