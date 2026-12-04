/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { workflowRegistryStoreMock } from '@sim/testing/mocks/workflow-registry-store.mock'
import { sleep } from '@sim/utils/helpers'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/stores/workflows/registry/store', () => workflowRegistryStoreMock)

import { ApiClientError } from '@/lib/api/client/errors'
import { listWorkspacesContract } from '@/lib/api/contracts'
import { removeWorkspaceMemberContract } from '@/lib/api/contracts/invitations'
import { useWorkspaceManagement } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks/use-workspace-management'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
const push = nextNavigationMockFns.router.push
const LEFT_PATH = '/workspace/ws-a/w/flow-1'

const workspace = (id: string) => ({ id, name: id, ownerId: 'owner', permissions: 'write' })

let root: Root | undefined
let management: ReturnType<typeof useWorkspaceManagement> | undefined

function Probe({ workspaceId }: { workspaceId: string }) {
  management = useWorkspaceManagement({ workspaceId, sessionUserId: 'me' })
  return null
}

const queryClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })

function render(client: QueryClient, workspaceId: string) {
  act(() => {
    root?.render(
      <QueryClientProvider client={client}>
        <Probe workspaceId={workspaceId} />
      </QueryClientProvider>
    )
  })
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve()
      await sleep(1)
    }
  })
}

describe('leaving the open workspace', () => {
  let refuseLeave: (error: unknown) => void = () => {}

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    mockRequestJson.mockReset()
    nextNavigationMockFns.mockUsePathname.mockReturnValue(LEFT_PATH)
    mockRequestJson.mockImplementation((contract) => {
      if (contract === listWorkspacesContract) {
        return Promise.resolve({
          workspaces: ['ws-a', 'ws-b', 'ws-c'].map(workspace),
          lastActiveWorkspaceId: 'ws-a',
          pinnedWorkspaceIds: [],
          creationPolicy: null,
        })
      }
      if (contract === removeWorkspaceMemberContract) {
        return new Promise((_resolve, reject) => {
          refuseLeave = reject
        })
      }
      return Promise.resolve({ success: true })
    })
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = undefined
    management = undefined
  })

  const refusal = () =>
    new ApiClientError({ status: 400, message: 'Cannot remove the last admin', body: {} })

  it('returns the user to where they were when the leave is refused', async () => {
    const client = queryClient()
    render(client, 'ws-a')
    await flush()

    let leaving: Promise<void> | undefined
    act(() => {
      leaving = management?.handleLeaveWorkspace(workspace('ws-a') as never)
    })
    await flush()
    expect(push).toHaveBeenLastCalledWith('/workspace/ws-b')

    render(client, 'ws-b')
    refuseLeave(refusal())
    await act(() => expect(leaving).rejects.toThrow('Cannot remove the last admin'))
    expect(push).toHaveBeenLastCalledWith(LEFT_PATH)
  })

  it('leaves a user who has moved on to another workspace where they are', async () => {
    const client = queryClient()
    render(client, 'ws-a')
    await flush()

    let leaving: Promise<void> | undefined
    act(() => {
      leaving = management?.handleLeaveWorkspace(workspace('ws-a') as never)
    })
    await flush()

    render(client, 'ws-c')
    refuseLeave(refusal())
    await act(() => expect(leaving).rejects.toThrow('Cannot remove the last admin'))
    expect(push).not.toHaveBeenCalledWith(LEFT_PATH)
  })
})
