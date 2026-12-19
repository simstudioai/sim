/**
 * @vitest-environment jsdom
 *
 * The workspace's feature discovery is mounted on every page by the sidebar, beside the viewer's
 * permission config. These tests count the requests both make against real react-query.
 */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type AccessRequestDiscoveryEntry,
  discoverAccessRequestsContract,
} from '@/lib/api/contracts/access-requests'
import { getUserPermissionConfigContract } from '@/lib/api/contracts/permission-groups'
import { useUserPermissionConfig } from '@/ee/access-control/hooks/permission-groups'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'
import {
  accessRequestKeys,
  workspaceFeatureDiscoveryQuery,
} from '@/hooks/queries/utils/access-request-keys'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

const tablesEntry: AccessRequestDiscoveryEntry = {
  target: { kind: 'feature', configKey: 'hideTablesTab' },
  label: 'Tables',
  state: 'requestable',
  reason: null,
  pendingRequestId: null,
  pendingRequestByAnother: false,
}

let entries: AccessRequestDiscoveryEntry[]
let config: Record<string, boolean>
let discoveryReads: number
let permissionConfigReads: number
let root: Root
let queryClient: QueryClient

/** The sidebar's reads, or with `gated` those of a page behind `PermissionAccessBoundary`. */
function mountSidebarReads({ gated = false } = {}) {
  function Probe() {
    useDiscoverAccessRequests(workspaceFeatureDiscoveryQuery('ws-1'))
    useUserPermissionConfig('ws-1', gated ? { refetchInterval: 30_000 } : undefined)
    return null
  }
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>
    )
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  entries = [tablesEntry]
  config = {}
  discoveryReads = 0
  permissionConfigReads = 0
  mockRequestJson.mockImplementation(async (contract) => {
    if (contract === discoverAccessRequestsContract) {
      discoveryReads += 1
      return {
        enabled: true,
        organizationId: 'org-1',
        entries,
        total: entries.length,
        hasMore: false,
      }
    }
    if (contract === getUserPermissionConfigContract) {
      permissionConfigReads += 1
      return { permissionGroupId: null, groupName: null, config, managesPersonalApiKeys: false }
    }
    throw new Error('Unexpected request')
  })
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(document.createElement('div'))
})

afterEach(() => {
  act(() => root.unmount())
  queryClient.clear()
  vi.useRealTimers()
})

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

describe('workspace feature discovery polling', () => {
  it('shows a gated page a revocation in discovery within one policy poll', async () => {
    entries = [{ ...tablesEntry, state: 'allowed' }]
    mountSidebarReads({ gated: true })
    await advance(0)
    expect(discoveryReads).toBe(1)

    config = { hideTablesTab: true }
    entries = [tablesEntry]
    await advance(30_000)

    expect(discoveryReads).toBe(2)
  })

  it('checks back slowly while nothing is pending', async () => {
    mountSidebarReads()
    await advance(0)
    expect(discoveryReads).toBe(1)

    await advance(4 * 60_000)
    expect(discoveryReads).toBe(1)

    await advance(60_000)
    expect(discoveryReads).toBe(2)
  })

  it('polls every 30 seconds while the viewer has a request pending, and stops once it resolves', async () => {
    entries = [{ ...tablesEntry, pendingRequestId: 'request-1' }]
    mountSidebarReads()
    await advance(0)

    await advance(30_000)
    expect(discoveryReads).toBe(2)

    entries = [{ ...tablesEntry, state: 'allowed' }]
    await advance(30_000)
    expect(discoveryReads).toBe(3)

    await advance(60_000)
    expect(discoveryReads).toBe(3)
  })

  it('reloads the permission config at once when discovery reports a change', async () => {
    mountSidebarReads()
    await advance(0)
    expect(permissionConfigReads).toBe(1)

    entries = [{ ...tablesEntry, state: 'allowed' }]
    await act(() => queryClient.refetchQueries({ queryKey: accessRequestKeys.discoveries() }))
    await advance(0)

    expect(discoveryReads).toBe(2)
    expect(permissionConfigReads).toBe(2)
  })

  it('refreshes a stale permission config with each discovery read, and leaves a fresh one', async () => {
    mountSidebarReads()
    await advance(0)

    await act(() => queryClient.refetchQueries({ queryKey: accessRequestKeys.discoveries() }))
    await advance(0)
    expect(permissionConfigReads).toBe(1)

    await advance(5 * 60_000)
    expect(discoveryReads).toBe(3)
    expect(permissionConfigReads).toBe(2)
  })
})
