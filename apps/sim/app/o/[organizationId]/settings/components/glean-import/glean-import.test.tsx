/** @vitest-environment jsdom */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { page, reconnect } = vi.hoisted(() => ({
  page: { signIn: () => {}, cancel: () => {} },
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
  ConnectModal: (props: { onConnect: () => void; onCancel: () => void }) => {
    page.signIn = props.onConnect
    page.cancel = props.onCancel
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
  type GleanImportRun,
  type GleanImport as GleanImportState,
  getGleanImportContract,
  getGleanImportReportContract,
  startGleanImportPreviewContract,
  startGleanImportRunContract,
  updateGleanImportSelectionContract,
} from '@/lib/api/contracts/glean-import'
import { GleanImport } from '@/app/o/[organizationId]/settings/components/glean-import/glean-import'
import { useUpdateGleanImportSelection } from '@/hooks/queries/glean-import'

/** Shows what was read within the same `act`, and not from a timer some time after it. */
notifyManager.setScheduler(queueMicrotask)

const RUN: GleanImportRun = {
  id: 'run',
  trigger: 'manual',
  status: 'completed',
  sections: [],
  error: null,
  createdAt: '2026-05-31T00:00:00Z',
  startedAt: null,
  completedAt: null,
}

let root: Root
let client: QueryClient
let choose: ReturnType<typeof useUpdateGleanImportSelection>
let server: GleanImportState
let isDown: boolean
let reads: number
let save: () => void
let started: string[]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  started = []
  isDown = false
  reads = 0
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
      reads += 1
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

/** Waits until the page has read the import again and nothing else is loading. */
async function readAgain(change: () => void) {
  const before = reads
  await act(async () => change())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(reads).toBeGreaterThan(before)
    expect(client.isFetching()).toBe(0)
  })
}

const show = (shown: React.ReactNode) =>
  root.render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        {shown}
        <Choices />
      </QueryClientProvider>
    </NuqsTestingAdapter>
  )

/** Opens the page of someone whose sign-in was lost, and has them start signing in again. */
async function startSigningIn() {
  await readAgain(() => show(<GleanImport organizationId='org-1' />))
  await act(async () => page.signIn())
}

function finishSigningIn() {
  server.connection = 'connected'
  reconnect.finish()
}

const keepImporting = (isOn: boolean) =>
  act(async () => choose.mutate({ body: { keepImporting: isOn } }))

describe('signing in to Glean again', () => {
  it('carries on the import, once', async () => {
    await startSigningIn()
    expect(started).toEqual([])
    await readAgain(finishSigningIn)
    expect(started).toEqual(['import'])
  })

  it('looks through the Glean of someone who has not imported yet, once', async () => {
    server.firstImportedAt = null
    await startSigningIn()
    await readAgain(finishSigningIn)
    expect(started).toEqual(['preview'])
  })

  it('waits for a choice that is still being saved', async () => {
    await startSigningIn()
    await keepImporting(true)
    await readAgain(finishSigningIn)
    expect(started).toEqual([])
    await readAgain(() => save())
    expect(started).toEqual(['import'])
  })

  it('never goes by what the page showed before a reading that failed', async () => {
    await startSigningIn()
    await keepImporting(false)
    await readAgain(finishSigningIn)
    isDown = true
    await readAgain(() => save())
    expect(started).toEqual([])
    isDown = false
    await readAgain(() => void client.refetchQueries())
    expect(started).toEqual([])
  })

  it('forgets a sign-in that another one followed', async () => {
    await startSigningIn()
    isDown = true
    await readAgain(finishSigningIn)
    await act(async () => page.signIn())
    await act(async () => page.cancel())
    isDown = false
    await readAgain(() => void client.refetchQueries())
    expect(started).toEqual([])
  })

  it('starts nothing once they have left the page', async () => {
    await startSigningIn()
    await act(async () => {
      finishSigningIn()
      show(null)
    })
    await act(() => client.refetchQueries({ type: 'all' }))
    expect(started).toEqual([])
  })
})
