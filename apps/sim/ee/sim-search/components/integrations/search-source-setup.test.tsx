/**
 * @vitest-environment jsdom
 */

import { act, cloneElement, type ReactNode } from 'react'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import {
  kbConnectorsQueriesMock,
  kbConnectorsQueriesMockFns,
} from '@sim/testing/mocks/kb-connectors-queries.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetDeploymentShape } from '@/lib/core/config/deployment-shape'

vi.mock('@/hooks/queries/environment', () => ({
  usePersonalEnvironment: () => ({ data: {} }),
  useWorkspaceEnvironment: () => ({ data: { workspace: {}, personal: {} } }),
}))

const mocks = vi.hoisted(() => ({
  canAdmin: true,
  hasMaxAccess: true,
  availabilityReady: true,
  availabilityLoading: false,
  availabilityError: null as Error | null,
  refetchAvailability: vi.fn(),
  unavailableProviders: [] as string[],
  integrationAvailability: new Map<
    string,
    { oauthAvailable: boolean; state: 'ready' | 'limited' | 'unavailable' | 'misconfigured' }
  >(),
  userId: 'user-1',
  urlUpdate: vi.fn(),
  oauthReturn: vi.fn(),
  features: { knowledgeMemberAccess: true, knowledgeSourceMirroredAccess: true },
  create: vi.fn(),
  createAsync: vi.fn(),
  update: vi.fn(),
  applyAccess: vi.fn(),
  updateSearchIntegration: vi.fn(),
  prepare: vi.fn(),
  createPending: false,
  updatePending: false,
  accessPending: false,
  basesPending: false,
  basesError: null as Error | null,
  connectorsError: null as Error | null,
  connectorsPending: false,
  refetchBases: vi.fn(),
  refetchConnectors: vi.fn(),
  preparePending: false,
  prepareError: null as Error | null,
  prepareData: undefined as { knowledgeBaseId: string } | undefined,
  bases: [{ id: 'kb-search', name: 'Sim Search', isSearchIndex: true }] as {
    id: string
    name: string
    isSearchIndex?: boolean
  }[],
  connectors: [] as { id: string; connectorType: string; accessMode: string; status: string }[],
  credentials: [{ id: 'cred-source', name: 'Indexing account', provider: 'slack' }] as {
    id: string
    name: string
    provider: string
    type?: 'oauth' | 'service_account'
  }[],
  credentialGroup: null as {
    id: string
    name: string
    status: string
    options: {
      id: string
      label: string
      status: string
      provider: string
      configurationStatus: string
    }[]
  } | null,
  basesQuery: vi.fn(),
  connectorsQuery: vi.fn(),
}))

vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@/hooks/use-oauth-return', () => ({ useOAuthReturnForKBConnectors: mocks.oauthReturn }))
vi.mock('@/ee/sim-search/hooks/search-integrations', () => ({
  useUpdateSearchIntegration: () => ({ mutate: mocks.updateSearchIntegration }),
}))
vi.mock('@/hooks/use-github-installation-setup', () => ({
  useGitHubInstallationSetup: () => ({
    connect: vi.fn(),
    cancel: vi.fn(),
    pending: false,
    error: null,
  }),
}))
vi.mock('@/hooks/queries/access-requests', () => ({
  useDiscoverAccessRequests: () => ({ data: undefined }),
}))
vi.mock('@/hooks/use-permission-config', () => ({
  usePermissionConfig: () => ({
    config: { allowedKnowledgeConnectors: null },
    isCapabilityAllowed: () => true,
    integrationAvailability: new Map([
      ['slack', { oauthAvailable: true, state: 'ready' }],
      ['slack_v2', { oauthAvailable: true, state: 'ready' }],
      ...mocks.integrationAvailability,
    ]),
    oauthServiceAvailability: new Map(
      [
        'confluence',
        'google-drive',
        'google_drive',
        'google-email',
        'google-calendar',
        'jira',
        'github-repositories',
      ].map((providerId) => [providerId, !mocks.unavailableProviders.includes(providerId)])
    ),
    isIntegrationAvailabilityReady: mocks.availabilityReady,
    isIntegrationAvailabilityLoading: mocks.availabilityLoading,
    integrationAvailabilityError: mocks.availabilityError,
    refetchIntegrationAvailability: mocks.refetchAvailability,
  }),
}))
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/app/workspace/[workspaceId]/providers/workspace-host-provider', () => ({
  useWorkspaceHostContext: () => ({ ownerBilling: {}, features: mocks.features }),
  useOptionalWorkspaceHostContext: () => ({ ownerBilling: {}, features: mocks.features }),
}))
vi.mock('@/app/workspace/[workspaceId]/providers/workspace-permissions-context', () => ({
  useUserPermissionsContext: () => ({ canAdmin: mocks.canAdmin }),
}))
vi.mock('@/app/workspace/[workspaceId]/knowledge/[id]/hooks/use-connector-scope', () => ({
  useConnectorScope: (
    scope?:
      { kind: 'workspace'; workspaceId: string } | { kind: 'organization'; organizationId: string }
  ) => ({
    scope: scope ?? { kind: 'workspace', workspaceId: 'workspace-1' },
    canAdmin: mocks.canAdmin,
    memberAccessAvailable: mocks.features.knowledgeMemberAccess,
    mirroredAccessAvailable: mocks.features.knowledgeSourceMirroredAccess,
    hasMaxAccess: mocks.hasMaxAccess,
  }),
}))
vi.mock('@/hooks/queries/kb/connectors', () => kbConnectorsQueriesMock)
vi.mock('@/hooks/queries/oauth/credentials', () => ({
  useOAuthCredentials: () => ({
    data: mocks.credentials,
    isLoading: false,
    isSuccess: true,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
}))
vi.mock('@/hooks/queries/source-accounts', () => ({
  useSourceAccounts: () => ({
    data: { credentialGroup: mocks.credentialGroup },
    isLoading: false,
    isPending: false,
    isSuccess: true,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
    error: null,
  }),
}))
vi.mock('@/hooks/queries/selectors', () => ({
  useSelectorOptions: () => ({ data: [], isLoading: false, loadMore: vi.fn(), loadAll: vi.fn() }),
  useSelectorOptionDetails: () => ({ data: [], isLoading: false }),
  useSelectorOptionDetail: () => ({ data: undefined }),
}))
vi.mock('@/hooks/use-credential-refresh-triggers', () => ({
  useCredentialRefreshTriggers: () => undefined,
}))

import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { AddConnectorModal } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/add-connector-modal'
import { EditConnectorModal } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal'
import { useConnectorSetupStore } from '@/stores/connector-setup/store'

const mockPush = nextNavigationMockFns.router.push
nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'workspace-1' })
nextNavigationMockFns.mockUsePathname.mockReturnValue('/o/org-1/settings/integrations')
authClientMockFns.mockUseSession.mockImplementation(() => ({
  data: { user: { id: mocks.userId } },
}))

const connectorQueries = kbConnectorsQueriesMockFns
connectorQueries.mockUseSearchIndex.mockImplementation(
  (scope: { workspaceId?: string; organizationId?: string }, options: { enabled: boolean }) => {
    mocks.basesQuery(scope.workspaceId ?? scope.organizationId, options)
    return {
      data: { knowledgeBaseId: mocks.bases.find((base) => base.isSearchIndex)?.id ?? null },
      isPending: mocks.basesPending,
      isError: Boolean(mocks.basesError),
      error: mocks.basesError,
      isFetching: false,
      refetch: mocks.refetchBases,
    }
  }
)
connectorQueries.mockUseCreateConnector.mockImplementation(() => ({
  mutate: mocks.create,
  mutateAsync: mocks.createAsync,
  isPending: mocks.createPending,
}))
connectorQueries.mockUseUpdateConnector.mockImplementation(() => ({
  mutate: mocks.update,
  isPending: mocks.updatePending,
}))
connectorQueries.mockUseUpdateConnectorAccess.mockImplementation(() => ({
  mutate: mocks.applyAccess,
  isPending: mocks.accessPending,
}))
connectorQueries.mockUsePrepareSearchSource.mockImplementation(() => ({
  mutate: mocks.prepare,
  data: mocks.prepareData,
  isPending: mocks.preparePending,
  error: mocks.prepareError,
}))
connectorQueries.mockUseConnectorList.mockImplementation((id?: string) => {
  mocks.connectorsQuery(id)
  return {
    data: mocks.connectors,
    isError: Boolean(mocks.connectorsError),
    error: mocks.connectorsError,
    isPending: mocks.connectorsPending,
    isSuccess: !mocks.connectorsPending && !mocks.connectorsError,
    isFetching: mocks.connectorsPending,
    refetch: mocks.refetchConnectors,
  }
})
connectorQueries.mockUseConnectorDocuments.mockImplementation(() => ({
  data: { documents: [], total: 0 },
  isLoading: false,
}))
connectorQueries.mockUseExcludeConnectorDocument.mockImplementation(() => ({
  mutate: vi.fn(),
  isPending: false,
}))
connectorQueries.mockUseRestoreConnectorDocument.mockImplementation(() => ({
  mutate: vi.fn(),
  isPending: false,
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

async function render(node: ReactNode, searchParams = '') {
  if (!root) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }
  await act(async () =>
    root?.render(
      <NuqsTestingAdapter hasMemory searchParams={searchParams} onUrlUpdate={mocks.urlUpdate}>
        {node}
      </NuqsTestingAdapter>
    )
  )
}

/** A button's visible text, leaving out the hidden reason a disabled control carries. */
function visibleText(node: Element): string {
  return Array.from(node.childNodes)
    .map((child) => {
      if (child instanceof Element) return child.hasAttribute('hidden') ? '' : visibleText(child)
      return child.textContent ?? ''
    })
    .join('')
}

function button(label: string): HTMLButtonElement {
  const match = Array.from(document.querySelectorAll('button')).find(
    (node) => visibleText(node).trim() === label || node.getAttribute('aria-label') === label
  )
  expect(match, `Button ${label}`).toBeDefined()
  return match as HTMLButtonElement
}

async function click(element: HTMLElement) {
  await act(async () => element.click())
}

async function openSyncFrequency() {
  await act(async () => {
    button('Sync frequency').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
  })
}

function menuItem(label: string): HTMLElement {
  const match = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find(
    (node) => node.textContent?.trim() === label
  )
  expect(match, `Menu item ${label}`).toBeDefined()
  return match!
}

async function fill(placeholder: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)
  expect(input, `Input ${placeholder}`).not.toBeNull()
  await act(async () => input?.focus())
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input?.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function openCombo(currentLabel: string) {
  const combo = Array.from(document.querySelectorAll<HTMLElement>('[role="combobox"]')).find(
    (node) => node.textContent?.includes(currentLabel)
  )
  expect(combo, `Combobox ${currentLabel}`).toBeDefined()
  await click(combo!)
}

async function chooseCombo(currentLabel: string, nextLabel: string) {
  await openCombo(currentLabel)
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (node) => node.textContent?.trim() === nextLabel
  )
  expect(option, `Option ${nextLabel}`).toBeDefined()
  await act(async () => option?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
}

/** A ChipDropdown trigger (a menu button), found by the label it shows. */
function dropdown(currentLabel: string): HTMLButtonElement {
  const trigger = Array.from(
    document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')
  ).find((node) => node.textContent?.includes(currentLabel))
  if (!trigger) throw new Error(`Dropdown ${currentLabel} not found`)
  return trigger
}

async function chooseDropdown(currentLabel: string, nextLabel: string) {
  await act(async () => {
    dropdown(currentLabel).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
  })
  await click(menuItem(nextLabel))
}

function connector(overrides: Partial<ConnectorData> = {}): ConnectorData {
  return {
    id: 'connector-1',
    knowledgeBaseId: 'kb-search',
    connectorType: 'slack',
    credentialId: null,
    sourceConfig: {},
    syncMode: 'full',
    syncIntervalMinutes: 1440,
    status: 'active',
    lastSyncAt: null,
    lastSyncError: null,
    lastSyncDocCount: null,
    nextSyncAt: null,
    consecutiveFailures: 0,
    accessMode: 'members',
    viewerMembership: null,
    credentialGroupId: 'group-1',
    credentialGroupOptionId: 'option-1',
    memberSyncStatus: 'idle',
    lastMemberSyncAt: null,
    nextMemberSyncAt: null,
    lastMemberSyncError: null,
    memberSyncConsecutiveFailures: 0,
    accessRewritePending: false,
    restorableUntil: null,
    keptDocumentRetentionHours: null,
    createdAt: '2026-09-04T00:00:00Z',
    updatedAt: '2026-09-04T00:00:00Z',
    ...overrides,
  }
}

beforeEach(() => {
  mocks.userId = 'user-1'
  useConnectorSetupStore.getState().reset()
  mocks.canAdmin = true
  mocks.hasMaxAccess = true
  mocks.availabilityReady = true
  mocks.availabilityLoading = false
  mocks.availabilityError = null
  mocks.unavailableProviders = []
  mocks.features = { knowledgeMemberAccess: true, knowledgeSourceMirroredAccess: true }
  mocks.createPending = false
  mocks.updatePending = false
  mocks.accessPending = false
  mocks.basesPending = false
  mocks.basesError = null
  mocks.connectorsError = null
  mocks.connectorsPending = false
  mocks.preparePending = false
  mocks.prepareError = null
  mocks.prepareData = undefined
  mocks.bases = [{ id: 'kb-search', name: 'Sim Search', isSearchIndex: true }]
  mocks.connectors = []
  mocks.integrationAvailability.clear()
  mocks.credentials = [{ id: 'cred-source', name: 'Indexing account', provider: 'slack' }]
  mocks.credentialGroup = {
    id: 'group-1',
    name: 'Workspace accounts',
    status: 'active',
    options: [
      {
        id: 'option-1',
        label: 'Slack',
        provider: 'slack',
        status: 'active',
        configurationStatus: 'ready',
      },
    ],
  }
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
  resetDeploymentShape()
})

describe('member content credentials in real add and edit dialogs', () => {
  it('does not select a dedicated content credential just because one browse account exists', async () => {
    await render(
      <AddConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        initialConnectorType='slack'
        initialAccessMode='members'
      />
    )
    expect(document.body.textContent).toContain('Connected members')
    expect(document.body.textContent).not.toContain('Max Messages')
    await click(button('Create and invite'))
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      connectorType: 'slack',
      accessMode: 'members',
    })
    expect(mocks.create.mock.calls[0][0].credentialId).toBeUndefined()
    expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('credentialGroupId')
    expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('credentialGroupOptionId')
  })

  it('submits a deliberately selected dedicated account and clears source-specific state on back', async () => {
    await render(
      <AddConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        initialConnectorType='slack'
        initialAccessMode='members'
      />
    )
    await chooseCombo('Connected members', 'Indexing account')
    await fill('e.g. hr, legal, C01ABC23DEF', 'legal')
    await click(button('Create and invite'))
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      credentialId: 'cred-source',
      sourceConfig: { excludeChannels: 'legal' },
    })
    await click(button('Choose another source'))
    await fill('Search sources…', 'gitlab')
    await click(button('GitLab'))
    expect(document.body.textContent).not.toContain('Connected members')
    expect(document.body.textContent).not.toContain('Administrator token')
    expect(document.body.textContent).toContain('Everyone in this workspace')
    await fill('Enter your GitLab PAT', 'new-pat')
    await fill('gitlab.example.com', 'gitlab.example.test')
    await fill('group/project or numeric ID', '1')
    expect(button('Connect and sync')).toBeEnabled()
    await click(button('Connect and sync'))
    expect(mocks.create.mock.calls[1][0]).toMatchObject({
      connectorType: 'gitlab',
      accessMode: 'workspace',
      apiKey: 'new-pat',
    })
    expect(mocks.create.mock.calls[1][0].sourceConfig).not.toHaveProperty('excludeChannels')
    expect(mocks.create.mock.calls[1][0]).not.toHaveProperty('credentialId')
  })

  it('changes indexing authority without warning that the existing member group will lose access', async () => {
    await render(
      <EditConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        connector={connector()}
      />
    )
    await chooseCombo('Connected members', 'Indexing account')
    expect(document.body.textContent).not.toContain('Members of the previous group lose access')
    expect(button('Save')).toBeDisabled()
    await click(button('Change sync account'))
    expect(mocks.applyAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        knowledgeBaseId: 'kb-search',
        connectorId: 'connector-1',
        access: {
          accessMode: 'members',
          credentialId: 'cred-source',
        },
      }),
      expect.any(Object)
    )
  })

  it('saves source settings without changing a dedicated indexing account', async () => {
    await render(
      <EditConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        connector={connector({ credentialId: 'cred-source' })}
      />
    )
    await fill('e.g. hr, legal, C01ABC23DEF', 'legal')
    await click(button('Save'))
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: 'connector-1',
        updates: { sourceConfig: expect.objectContaining({ excludeChannels: 'legal' }) },
      }),
      expect.any(Object)
    )
    expect(mocks.applyAccess).not.toHaveBeenCalled()
  })

  it('sends explicit null when returning to connected members and locks access controls for readers', async () => {
    const existing = connector({ credentialId: 'cred-source' })
    await render(
      <EditConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        connector={existing}
      />
    )
    await chooseCombo('Indexing account', 'Connected members')
    await click(button('Change sync account'))
    expect(mocks.applyAccess.mock.calls[0][0].access.credentialId).toBeNull()
    mocks.canAdmin = false
    await render(
      <EditConnectorModal
        key='reader'
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        connector={existing}
      />
    )
    const combo = Array.from(document.querySelectorAll('[role="combobox"]')).find((node) =>
      node.textContent?.includes('Indexing account')
    )
    expect(combo).toHaveAttribute('aria-disabled', 'true')
    expect(document.body.textContent).toContain('Member accounts')
    expect(
      Array.from(document.querySelectorAll('[role="radio"]')).filter((node) =>
        ['Workspace', 'Member accounts', 'Admin or service account'].includes(
          node.textContent ?? ''
        )
      )
    ).toHaveLength(0)
    expect(document.body.textContent).not.toContain('Change sync account')
  })
})

describe('administrator source prerequisites in real connector dialogs', () => {
  const adminEmailPlaceholder = 'admin@yourcompany.com'
  const folderPlaceholder = 'e.g. 1aBcDeFg…, 2cDeFgHi… (comma-separated for multiple)'
  const driveCredential = {
    id: 'drive-credential',
    name: 'Drive indexing account',
    provider: 'google-drive',
    type: 'service_account' as const,
  }

  beforeEach(() => {
    mocks.credentials = [driveCredential]
  })

  it('preserves a deliberate Gmail date-range draft and keeps general KB defaults separate', async () => {
    const key = 'gmail-all-time'
    useConnectorSetupStore.getState().saveDraft(key, {
      sourceConfig: { dateRange: 'all' },
      canonicalModes: {},
      accessMode: 'members',
      credentialId: null,
      contentCredentialId: null,
      disabledTagIds: [],
      savedAt: Date.now(),
    })
    await render(
      <AddConnectorModal
        key='search'
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        isSearchIndex
        initialConnectorType='gmail'
        initialAccessMode='members'
        setupDraftKey={key}
      />
    )
    expect(document.body.textContent).toContain('All time')
    expect(document.body.textContent).not.toContain('Last 6 months')
    await click(button('Create and invite'))
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ sourceConfig: expect.objectContaining({ dateRange: 'all' }) }),
      expect.any(Object)
    )
    await render(
      <AddConnectorModal
        key='general'
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-general'
        initialConnectorType='gmail'
        initialAccessMode='workspace'
      />
    )
    expect(document.body.textContent).toContain('All time (default)')
    expect(document.body.textContent).not.toContain('Last 6 months')
  })

  it('does not reapply the default date window over a user edit on later renders', async () => {
    const modal = (
      <AddConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        isSearchIndex
        initialConnectorType='gmail'
        initialAccessMode='members'
      />
    )
    await render(modal)
    await chooseDropdown('Last 6 months', 'All time')
    await render(cloneElement(modal))
    expect(document.body.textContent).toContain('All time')
    expect(document.body.textContent).not.toContain('Last 6 months')
    await click(button('Create and invite'))
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceConfig: expect.objectContaining({ dateRange: 'all' }),
      }),
      expect.any(Object)
    )
  })

  it.each(['ready', 'limited', 'unavailable', 'misconfigured'] as const)(
    'uses canonical Confluence availability for inline service-account setup when %s',
    async (state) => {
      mocks.credentials = []
      mocks.integrationAvailability.set('confluence_v2', { oauthAvailable: true, state })
      await render(
        <AddConnectorModal
          open
          onOpenChange={vi.fn()}
          knowledgeBaseId='kb-search'
          isSearchIndex
          initialConnectorType='confluence'
          initialAccessMode='admin'
        />
      )
      await openCombo('Select service account')
      const options = Array.from(document.querySelectorAll('[role="option"]'))
      expect(
        options.some((node) => node.textContent?.trim() === 'Connect Confluence account')
      ).toBe(false)
      const serviceAccountOption = options.find(
        (node) => node.textContent?.trim() === 'Add service account'
      )

      expect(Boolean(serviceAccountOption)).toBe(state === 'ready' || state === 'limited')
    }
  )

  it.each([
    { type: 'google_drive', provider: 'google-drive' },
    { type: 'gmail', provider: 'google-email' },
    { type: 'google_calendar', provider: 'google-calendar' },
  ])(
    'requires the Directory administrator email in $type administrator mode and refuses empty or blank subjects',
    async ({ type, provider }) => {
      mocks.credentials = [{ ...driveCredential, provider }]
      await render(
        <AddConnectorModal
          open
          onOpenChange={vi.fn()}
          knowledgeBaseId='ordinary-kb'
          initialConnectorType={type}
          initialAccessMode='admin'
        />
      )
      expect(document.body.textContent).toContain('Directory administrator email*')
      expect(button('Connect and sync')).toBeDisabled()
      await click(button('Connect and sync'))
      expect(mocks.create).not.toHaveBeenCalled()
      await fill(adminEmailPlaceholder, '   ')
      expect(button('Connect and sync')).toBeDisabled()

      await fill(adminEmailPlaceholder, 'admin@example.com')
      expect(button('Connect and sync')).toBeEnabled()
      await click(button('Connect and sync'))
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          connectorType: type,
          accessMode: 'admin',
          credentialId: driveCredential.id,
          sourceConfig: expect.objectContaining({ adminEmail: 'admin@example.com' }),
        }),
        expect.any(Object)
      )
    }
  )

  it.each([
    { type: 'google_drive', provider: 'google-drive', name: 'Google Drive' },
    { type: 'gmail', provider: 'google-email', name: 'Gmail' },
    { type: 'google_calendar', provider: 'google-calendar', name: 'Google Calendar' },
  ])(
    'excludes personal OAuth accounts and stale OAuth drafts from $type administrator setup',
    async ({ type, provider, name }) => {
      const oauthCredential = {
        id: 'drive-personal',
        name: 'Personal Drive account',
        provider,
        type: 'oauth' as const,
      }
      mocks.credentials = [oauthCredential]
      const setupDraftKey = `user-1:workspace-1:kb-search:${type}`
      useConnectorSetupStore.getState().saveDraft(setupDraftKey, {
        sourceConfig: { adminEmail: 'admin@example.com' },
        canonicalModes: {},
        accessMode: 'admin',
        credentialId: oauthCredential.id,
        contentCredentialId: null,
        disabledTagIds: [],
        savedAt: Date.now(),
      })
      const modal = (
        <AddConnectorModal
          open
          onOpenChange={vi.fn()}
          knowledgeBaseId='ordinary-kb'
          initialConnectorType={type}
          setupDraftKey={setupDraftKey}
        />
      )
      await render(modal)
      expect(document.body.textContent).toContain('Service account')
      expect(document.body.textContent).not.toContain(oauthCredential.name)
      expect(button('Connect and sync')).toBeDisabled()
      const picker = Array.from(document.querySelectorAll<HTMLElement>('[role="combobox"]')).find(
        (node) => node.textContent?.includes('Select service account')
      )!
      await click(picker)
      expect(document.body.textContent).not.toContain(`Connect ${name} account`)
      expect(document.body.textContent).not.toContain(oauthCredential.name)
      await click(picker)
      mocks.credentials = [oauthCredential, { ...driveCredential, provider }]
      await render(cloneElement(modal))

      expect(button('Connect and sync')).toBeEnabled()
      await click(button('Connect and sync'))

      expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ credentialId: driveCredential.id, accessMode: 'admin' }),
        expect.any(Object)
      )
    }
  )

  it('replaces an existing Drive administrator account through the access operation', async () => {
    const oauthCredential = {
      id: 'drive-personal',
      name: 'Personal Drive account',
      provider: 'google-drive',
      type: 'oauth' as const,
    }
    const replacement = { ...driveCredential, id: 'drive-new', name: 'Replacement service account' }
    mocks.credentials = [oauthCredential, driveCredential, replacement]
    await render(
      <EditConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        isSearchIndex
        connector={connector({
          connectorType: 'google_drive',
          accessMode: 'admin',
          credentialId: driveCredential.id,
          sourceConfig: { adminEmail: 'admin@example.com' },
        })}
      />
    )
    const picker = Array.from(document.querySelectorAll<HTMLElement>('[role="combobox"]')).find(
      (node) => node.textContent?.includes(driveCredential.name)
    )!
    await click(picker)
    expect(document.body.textContent).not.toContain(oauthCredential.name)
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (node) => node.textContent?.trim() === replacement.name
    )!
    await act(async () => option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(button('Save')).toBeEnabled()
    expect(document.body.textContent).not.toContain('Change service account')

    await click(button('Save'))

    expect(mocks.applyAccess).toHaveBeenCalledExactlyOnceWith(
      {
        knowledgeBaseId: 'kb-search',
        connectorId: 'connector-1',
        access: { accessMode: 'admin', credentialId: replacement.id },
      },
      expect.any(Object)
    )
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('guides a general knowledge-base member source back to saving its crawl subject without losing drafts or combining mutations', async () => {
    const existing = connector({
      connectorType: 'google_drive',
      sourceConfig: { folderId: 'original-folder', _canonicalModes: { folderId: 'advanced' } },
    })
    await render(
      <EditConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-general'
        connector={existing}
      />
    )
    await fill(folderPlaceholder, 'draft-folder')
    await click(button('Service account'))
    expect(document.body.textContent).toContain(
      'Set Crawl as and save before changing the connection method'
    )
    expect(button('Apply connection method')).toHaveAttribute('aria-disabled', 'true')
    expect(button('Save')).toBeDisabled()
    await fill(adminEmailPlaceholder, 'admin@example.com')
    expect(button('Apply connection method')).toHaveAttribute('aria-disabled', 'true')
    await click(button('Edit settings'))

    expect(button('Member accounts')).toHaveAttribute('aria-checked', 'true')
    expect(document.querySelector(`input[placeholder="${folderPlaceholder}"]`)).toHaveValue(
      'draft-folder'
    )
    expect(document.querySelector(`input[placeholder="${adminEmailPlaceholder}"]`)).toHaveValue(
      'admin@example.com'
    )
    expect(button('Save')).toBeEnabled()
    await click(button('Save'))
    expect(mocks.update).toHaveBeenCalledOnce()
    expect(mocks.update.mock.calls[0][0]).toMatchObject({
      updates: {
        sourceConfig: {
          adminEmail: 'admin@example.com',
          folderId: ['draft-folder'],
          _canonicalModes: { folderId: 'advanced' },
        },
      },
    })
    expect(mocks.applyAccess).not.toHaveBeenCalled()

    await render(
      <EditConnectorModal
        key='saved-settings'
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-general'
        connector={connector({
          ...existing,
          sourceConfig: mocks.update.mock.calls[0][0].updates.sourceConfig,
        })}
      />
    )
    await click(button('Service account'))
    await chooseCombo('Select Google Drive account', driveCredential.name)
    expect(button('Apply connection method')).toBeEnabled()
    await click(button('Apply connection method'))
    expect(mocks.applyAccess).toHaveBeenCalledExactlyOnceWith(
      {
        knowledgeBaseId: 'kb-general',
        connectorId: existing.id,
        access: { accessMode: 'admin', credentialId: driveCredential.id },
      },
      expect.any(Object)
    )
    expect(mocks.update).toHaveBeenCalledOnce()
  })

  it('does not offer Confluence administrator access while its member identity feature is unavailable', async () => {
    mocks.features.knowledgeMemberAccess = false
    await render(
      <EditConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        isSearchIndex
        connector={connector({
          connectorType: 'confluence',
          sourceConfig: { domain: 'team.atlassian.net', spaceKey: 'ENG' },
        })}
      />
    )
    expect(document.body.textContent).toContain('Member accounts')
    expect(
      Array.from(document.querySelectorAll('button')).some((node) =>
        ['Admin or service account', 'Apply connection method'].includes(visibleText(node))
      )
    ).toBe(false)
    expect(mocks.applyAccess).not.toHaveBeenCalled()
  })

  it('blocks a general knowledge-base Confluence administrator transition when identity access becomes unavailable', async () => {
    mocks.credentials = [
      {
        id: 'confluence-account',
        name: 'Confluence indexing account',
        provider: 'confluence',
        type: 'service_account',
      },
    ]
    const existing = connector({
      connectorType: 'confluence',
      sourceConfig: { domain: 'team.atlassian.net', spaceKey: 'ENG' },
    })
    const modal = (
      <EditConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-general'
        connector={existing}
      />
    )
    await render(modal)
    await click(button('Service account'))
    await chooseCombo('Select Confluence account', 'Confluence indexing account')
    expect(button('Apply connection method')).toBeEnabled()
    mocks.features.knowledgeMemberAccess = false
    await render(cloneElement(modal))
    expect(button('Apply connection method')).toHaveAttribute('aria-disabled', 'true')
    await click(button('Apply connection method'))
    expect(mocks.applyAccess).not.toHaveBeenCalled()
  })

  it.each(['creating', 'saving', 'switching access'] as const)(
    'disables generic source inputs, dropdowns, selectors, and mode toggles while %s',
    async (phase) => {
      mocks.createPending = phase === 'creating'
      mocks.updatePending = phase === 'saving'
      mocks.accessPending = phase === 'switching access'
      await render(
        phase === 'creating' ? (
          <AddConnectorModal
            open
            onOpenChange={vi.fn()}
            knowledgeBaseId='kb-search'
            isSearchIndex
            initialConnectorType='google_drive'
            initialAccessMode='admin'
          />
        ) : (
          <EditConnectorModal
            open
            onOpenChange={vi.fn()}
            knowledgeBaseId='kb-search'
            isSearchIndex
            connector={connector({
              connectorType: 'google_drive',
              accessMode: 'admin',
              credentialId: driveCredential.id,
              sourceConfig: { adminEmail: 'admin@example.com' },
            })}
          />
        )
      )
      expect(document.querySelector(`input[placeholder="${adminEmailPlaceholder}"]`)).toBeDisabled()
      expect(button('Switch Folders to manual input')).toHaveAttribute('aria-disabled', 'true')
      expect(dropdown('Select file type')).toBeDisabled()
      const folders = Array.from(document.querySelectorAll('[role="combobox"]')).find((node) =>
        node.textContent?.includes('Select one or more folders (optional)')
      )
      expect(folders).toHaveAttribute('aria-disabled', 'true')
    }
  )
})

describe('canonical Search connector safety', () => {
  it('offers only reviewed source types, including when a deep link names an unsupported provider', async () => {
    await render(
      <AddConnectorModal
        open
        onOpenChange={() => {}}
        knowledgeBaseId='kb-search'
        isSearchIndex
        initialConnectorType='airtable'
      />
    )
    const sourceButtons = Array.from(document.querySelectorAll('button')).filter((node) =>
      [
        'Confluence',
        'GitHub',
        'GitLab',
        'Gmail',
        'Google Calendar',
        'Google Drive',
        'Jira',
        'Slack',
        'Airtable',
        'Google Chat',
      ].some((name) => node.textContent?.trim() === name)
    )
    expect(sourceButtons.map((node) => node.textContent?.trim())).toHaveLength(8)
    expect(sourceButtons.some((node) => node.textContent?.trim() === 'Airtable')).toBe(false)
    expect(sourceButtons.some((node) => node.textContent?.trim() === 'Google Chat')).toBe(false)
  })

  it('keeps an existing Search member source out of workspace-wide mode', async () => {
    await render(
      <EditConnectorModal
        open
        onOpenChange={() => {}}
        knowledgeBaseId='kb-search'
        isSearchIndex
        connector={connector()}
      />
    )
    expect(document.body.textContent).toContain('Member accounts')
    expect(
      Array.from(document.querySelectorAll('[role="radio"]')).filter((node) =>
        ['Workspace', 'Member accounts', 'Admin or service account'].includes(
          node.textContent ?? ''
        )
      )
    ).toHaveLength(0)
    expect(
      Array.from(document.querySelectorAll('button')).some(
        (node) => node.textContent === 'Workspace'
      )
    ).toBe(false)
    expect(document.body.textContent).not.toContain('Everyone in this workspace')
  })
})

describe('resuming Search source setup', () => {
  const key = 'user-1:workspace-1:kb-search:slack:choose'

  it('restores the source configuration and content account after an account-settings detour', async () => {
    const onCreated = vi.fn()
    const form = (
      <AddConnectorModal
        open
        onOpenChange={vi.fn()}
        onCreated={onCreated}
        knowledgeBaseId='kb-search'
        isSearchIndex
        initialConnectorType='slack'
        initialAccessMode='members'
        setupDraftKey={key}
      />
    )
    await render(form)
    await chooseCombo('Connected members', 'Indexing account')
    await fill('e.g. hr, legal, C01ABC23DEF', 'legal')
    mocks.credentialGroup = null
    await render(cloneElement(form))
    const setup = Array.from(document.querySelectorAll('a')).find(
      (link) => link.textContent === 'Set up Slack'
    )
    expect(setup?.getAttribute('href')).toBe('/workspace/workspace-1/settings/credential-groups')
    setup?.addEventListener('click', (event) => event.preventDefault())
    await click(setup!)
    expect(useConnectorSetupStore.getState().getDraft(key)).toMatchObject({
      sourceConfig: { excludeChannels: 'legal' },
      contentCredentialId: 'cred-source',
      accessMode: 'members',
    })
    await act(async () => root?.unmount())
    root = null
    container?.remove()
    await useConnectorSetupStore.persist.rehydrate()
    mocks.credentialGroup = {
      id: 'group-1',
      name: 'Workspace accounts',
      status: 'active',
      options: [
        {
          id: 'option-1',
          label: 'Slack',
          provider: 'slack',
          status: 'active',
          configurationStatus: 'ready',
        },
      ],
    }
    await render(form)
    expect(
      document.querySelector<HTMLInputElement>('input[placeholder="e.g. hr, legal, C01ABC23DEF"]')
        ?.value
    ).toBe('legal')
    expect(document.body.textContent).not.toContain('Connected members')
    await click(button('Create and invite'))
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      syncIntervalMinutes: 60,
      credentialId: 'cred-source',
      sourceConfig: { excludeChannels: 'legal' },
    })
    const created = connector()
    await act(async () => mocks.create.mock.calls[0][1].onSuccess(created))
    expect(onCreated).toHaveBeenCalledWith('slack', created)
    expect(mockPush).not.toHaveBeenCalled()
    expect(useConnectorSetupStore.getState().getDraft(key)).toBeUndefined()
  })

  it('selects the verified OAuth account instead of the previously selected one', async () => {
    mocks.credentials = [
      { id: 'cred-source', name: 'Old account', provider: 'google_drive' },
      { id: 'cred-new', name: 'New account', provider: 'google_drive' },
    ]
    await render(
      <AddConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='kb-search'
        isSearchIndex
        initialConnectorType='google_drive'
      />
    )
    await act(async () => mocks.oauthReturn.mock.calls.at(-1)?.[1]('cred-new'))
    const account = document.querySelector('[role="combobox"]')
    expect(account?.textContent).toContain('New account')
  })

  it('keeps Live unavailable without Max while allowing a manual schedule', async () => {
    mocks.hasMaxAccess = false
    await render(
      <AddConnectorModal
        open
        onOpenChange={vi.fn()}
        knowledgeBaseId='ordinary-kb'
        initialConnectorType='google_drive'
      />
    )
    await openSyncFrequency()
    expect(menuItem('Live (Max)')).toHaveAttribute('aria-disabled', 'true')
    await click(menuItem('Live (Max)'))
    expect(button('Sync frequency')).toHaveTextContent('Daily')
    await click(menuItem('Manual only'))
    expect(button('Sync frequency')).toHaveTextContent('Manual only')
  })
})

describe('adding several GitLab groups at once', () => {
  const GROUPS_PLACEHOLDER = 'group/subgroup or numeric ID, one per line'

  async function openGroupSetup(onOpenChange = vi.fn()) {
    await render(
      <AddConnectorModal
        open
        onOpenChange={onOpenChange}
        knowledgeBaseId='kb-search'
        scope={{ kind: 'organization', organizationId: 'org-1' }}
        isSearchIndex
        initialConnectorType='gitlab'
        initialAccessMode='admin'
        lockConnectorType
        lockedAccessMode='admin'
      />
    )
    await fill('Enter your GitLab PAT', 'admin-pat')
    await fill('gitlab.example.com', 'gitlab.example.test')
    await chooseDropdown('Project', 'Group')
  }

  function groupsField() {
    const field = document.querySelector<HTMLTextAreaElement>(
      `textarea[placeholder="${GROUPS_PLACEHOLDER}"]`
    )
    expect(field, 'Groups field').not.toBeNull()
    return field as HTMLTextAreaElement
  }

  async function enterGroups(value: string) {
    const field = groupsField()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        field,
        value
      )
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('creates one source per distinct group, one at a time, with the same settings', async () => {
    const pending: (() => void)[] = []
    mocks.createAsync.mockImplementation(
      () => new Promise<void>((resolve) => pending.push(resolve))
    )
    const onOpenChange = vi.fn()
    await openGroupSetup(onOpenChange)
    await enterGroups('group-a\n\n  group-b  \ngroup-a\n12\n')
    await click(button('Save connection'))

    for (let created = 1; created <= 3; created++) {
      expect(mocks.createAsync).toHaveBeenCalledTimes(created)
      await act(async () => pending[created - 1]())
    }
    expect(mocks.create).not.toHaveBeenCalled()
    const requests = mocks.createAsync.mock.calls.map(([request]) => request)
    expect(requests.map((request) => request.sourceConfig.group)).toEqual([
      'group-a',
      'group-b',
      '12',
    ])
    const { sourceConfig: firstConfig, ...first } = requests[0]
    for (const { sourceConfig, ...request } of requests) {
      expect(request).toEqual(first)
      expect({ ...sourceConfig, group: undefined }).toEqual({ ...firstConfig, group: undefined })
    }
    expect(requests[0]).toMatchObject({
      connectorType: 'gitlab',
      accessMode: 'admin',
      apiKey: 'admin-pat',
      organizationId: 'org-1',
      sourceConfig: { host: 'gitlab.example.test', scope: 'group' },
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('stops adding groups when the dialog is closed', async () => {
    const pending: (() => void)[] = []
    mocks.createAsync.mockImplementation(
      () => new Promise<void>((resolve) => pending.push(resolve))
    )
    const onOpenChange = vi.fn()
    await openGroupSetup(onOpenChange)
    await enterGroups('group-a\ngroup-b\ngroup-c')
    await click(button('Save connection'))
    mocks.createPending = true
    await act(async () => pending[0]())
    expect(mocks.createAsync).toHaveBeenCalledTimes(2)

    await click(button('Cancel'))
    await act(async () => pending[1]())

    expect(mocks.createAsync).toHaveBeenCalledTimes(2)
    expect(onOpenChange.mock.calls).toEqual([[false]])
  })

  it('stops adding groups when the dialog is unmounted', async () => {
    const pending: (() => void)[] = []
    mocks.createAsync.mockImplementation(
      () => new Promise<void>((resolve) => pending.push(resolve))
    )
    await openGroupSetup()
    await enterGroups('group-a\ngroup-b\ngroup-c')
    await click(button('Save connection'))
    await act(async () => pending[0]())

    await act(async () => root?.unmount())
    root = null
    await act(async () => pending[1]())

    expect(mocks.createAsync).toHaveBeenCalledTimes(2)
  })

  it('keeps the groups that were added and leaves only the failed ones to retry', async () => {
    mocks.createAsync.mockImplementation(async ({ sourceConfig }) => {
      if (sourceConfig.group === 'group-b') throw new Error('Group not found')
    })
    const onOpenChange = vi.fn()
    await openGroupSetup(onOpenChange)
    await enterGroups('group-a\ngroup-b\ngroup-c')
    await click(button('Save connection'))

    expect(mocks.createAsync).toHaveBeenCalledTimes(3)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(groupsField().value).toBe('group-b')
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'group-b: Group not found'
    )

    mocks.createAsync.mockClear()
    mocks.createAsync.mockResolvedValue(undefined)
    await enterGroups('group-b\ngroup-d')
    await click(button('Save connection'))
    expect(mocks.createAsync.mock.calls.map(([request]) => request.sourceConfig.group)).toEqual([
      'group-b',
      'group-d',
    ])
  })

  it('sends a single group through the existing create request', async () => {
    await openGroupSetup()
    await enterGroups('  group-a  \n')
    await click(button('Save connection'))

    expect(mocks.createAsync).not.toHaveBeenCalled()
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(mocks.create.mock.calls[0][0].sourceConfig.group).toBe('group-a')
  })

  it('refuses more than 100 groups in one submission', async () => {
    await openGroupSetup()
    await enterGroups(Array.from({ length: 101 }, (_, index) => `group-${index}`).join('\n'))
    await click(button('Save connection'))

    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.createAsync).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('100 groups')
  })

  async function attachCsv(title: string, content: string) {
    const input = document.querySelector<HTMLInputElement>(
      `input[type="file"][aria-label="${title}"]`
    )
    expect(input, `File input ${title}`).not.toBeNull()
    const file = Object.assign(new File([content], `${title}.csv`), {
      arrayBuffer: async () => new TextEncoder().encode(content).buffer,
    })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('adds several groups in CSV mode without files, each waiting for its permission import', async () => {
    mocks.createAsync.mockResolvedValue(undefined)
    await openGroupSetup()
    await click(button('Non-admin token'))
    await enterGroups('group-a\ngroup-b')
    await click(button('Save connection'))

    const requests = mocks.createAsync.mock.calls.map(([request]) => request)
    expect(requests.map((request) => request.sourceConfig.group)).toEqual(['group-a', 'group-b'])
    for (const request of requests) {
      expect(request.permissionConfig).toEqual({ provider: 'gitlab', mode: 'csv' })
    }
  })

  it('refuses CSV files when adding several groups', async () => {
    await openGroupSetup()
    await click(button('Non-admin token'))
    await attachCsv('User mapping', '1,a@example.test')
    await attachCsv('Project permissions', 'group-a/project,1')
    await enterGroups('group-a\ngroup-b')
    await click(button('Save connection'))

    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.createAsync).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'Attach CSV files only when adding one group'
    )
  })
})
