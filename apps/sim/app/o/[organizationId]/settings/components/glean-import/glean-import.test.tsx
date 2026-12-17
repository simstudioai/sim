/** @vitest-environment jsdom */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { page, reconnect } = vi.hoisted(() => ({
  page: { signIn: () => {} },
  reconnect: { finish: () => {} },
}))

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => ({
  useOrganizationContext: () => ({ viewer: { isAdmin: false } }),
}))
vi.mock('@/components/settings/settings-panel', () => ({
  SettingsPanel: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@/app/o/[organizationId]/settings/components/glean-import/connect-modal', () => ({
  ConnectModal: ({ onConnect }: { onConnect: () => void }) => {
    page.signIn = onConnect
    return null
  },
}))
vi.mock('@/app/o/[organizationId]/settings/components/glean-import/report-view', () => ({
  ReportView: () => null,
}))
vi.mock('@/hooks/queries/organization-accounts', () => {
  const idle = { isPending: false, error: null, reset: () => {}, cancel: () => {} }
  const server = { id: 'glean-server', managedConnectorId: 'glean' }
  return {
    useOrganizationAccounts: () => ({
      data: {
        credentialGroup: { mcpServers: [server] },
        viewerMcpAccounts: [{ mcpServerId: server.id, credentialId: 'own' }],
      },
    }),
    useConnectOrganizationAccount: () => idle,
    useDisconnectPersonalOrganizationAccount: () => idle,
    useReconnectPersonalOrganizationAccount: () => ({
      ...idle,
      mutateAsync: () =>
        new Promise<void>((resolve) => {
          reconnect.finish = resolve
        }),
    }),
  }
})

import {
  type GleanImport as GleanImportState,
  getGleanImportContract,
  getGleanImportReportContract,
  startGleanImportPreviewContract,
  startGleanImportRunContract,
  updateGleanImportSelectionContract,
} from '@/lib/api/contracts/glean-import'
import { GleanImport } from '@/app/o/[organizationId]/settings/components/glean-import/glean-import'
import { useUpdateGleanImportSelection } from '@/hooks/queries/glean-import'

const RUN = {
  id: 'run',
  trigger: 'manual',
  status: 'completed',
  sections: [],
  error: null,
  createdAt: '2026-05-31T00:00:00Z',
  startedAt: null,
  completedAt: null,
} as const

let root: Root
let client: QueryClient
let choose: ReturnType<typeof useUpdateGleanImportSelection>
let server: GleanImportState
let isDown: boolean
let save: () => void
let started: string[]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  started = []
  isDown = false
  server = {
    enabled: true,
    syncIntervalMinutes: 1440,
    connection: 'needs_reauth',
    kinds: [],
    keepImporting: true,
    hasPersonalWorkspace: true,
    personalWorkspacesEnabled: true,
    latestRun: RUN,
    firstImportedAt: '2026-05-31T00:00:00Z',
  }
  apiClientRequestMockFns.mockRequestJson.mockReset()
  apiClientRequestMockFns.mockRequestJson.mockImplementation(async (contract, { body }) => {
    if (contract === getGleanImportContract) {
      if (isDown) throw new Error('Down')
      return { import: { ...server } }
    }
    if (contract === getGleanImportReportContract) return { report: { sections: [] } }
    if (contract === updateGleanImportSelectionContract) {
      await new Promise<void>((resolve) => {
        save = resolve
      })
      server.keepImporting = body.keepImporting
      return {}
    }
    started.push(contract === startGleanImportRunContract ? body.action : 'preview')
    expect([startGleanImportRunContract, startGleanImportPreviewContract]).toContain(contract)
    const run = { ...RUN, id: `run-${started.length}`, status: 'completed' as const }
    server.latestRun = run
    return { run }
  })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(document.createElement('div'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
})

function Choices() {
  choose = useUpdateGleanImportSelection('org-1')
  return null
}

const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await act(() => new Promise((next) => setTimeout(next, 1)))
}

/** Opens the page of someone whose sign-in was lost, and has them start signing in again. */
async function startSigningIn() {
  await act(async () =>
    root.render(
      <NuqsTestingAdapter>
        <QueryClientProvider client={client}>
          <GleanImport organizationId='org-1' />
          <Choices />
        </QueryClientProvider>
      </NuqsTestingAdapter>
    )
  )
  await settle()
  await act(async () => page.signIn())
}

async function finishSigningIn() {
  server.connection = 'connected'
  reconnect.finish()
  await settle()
}

describe('signing in to Glean again', () => {
  it('carries on the import, once', async () => {
    await startSigningIn()
    expect(started).toEqual([])
    await finishSigningIn()
    expect(started).toEqual(['import'])
  })

  it('looks through the Glean of someone who has not imported yet, once', async () => {
    server.firstImportedAt = null
    await startSigningIn()
    await finishSigningIn()
    expect(started).toEqual(['preview'])
  })

  it('goes by what they chose while signing in, once that is saved', async () => {
    await startSigningIn()
    await act(async () => choose.mutate({ body: { keepImporting: false } }))
    await finishSigningIn()
    expect(started).toEqual([])
    save()
    await settle()
    expect(client.isMutating()).toBe(0)
    expect(started).toEqual([])
  })

  it('waits until the page could be read, instead of going by what it last showed', async () => {
    await startSigningIn()
    isDown = true
    await finishSigningIn()
    expect(started).toEqual([])
    isDown = false
    await act(() => client.refetchQueries())
    await settle()
    expect(started).toEqual(['import'])
  })

  it('starts nothing once they have left the page', async () => {
    await startSigningIn()
    server.connection = 'connected'
    reconnect.finish()
    await act(async () => root.render(null))
    await settle()
    expect(started).toEqual([])
  })
})
