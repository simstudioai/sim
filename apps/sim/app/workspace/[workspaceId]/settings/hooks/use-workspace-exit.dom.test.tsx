/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { workflowRegistryStoreMock } from '@sim/testing/mocks/workflow-registry-store.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@/lib/api/client/error-toast', () => ({ toastError: vi.fn() }))
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/stores/workflows/registry/store', () => workflowRegistryStoreMock)

import { toastError } from '@/lib/api/client/error-toast'
import { ApiClientError } from '@/lib/api/client/errors'
import { listWorkspacesContract } from '@/lib/api/contracts'
import { removeWorkspaceMemberContract } from '@/lib/api/contracts/invitations'
import { useWorkspaceExit } from '@/app/workspace/[workspaceId]/settings/hooks/use-workspace-exit'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
const push = nextNavigationMockFns.router.push
const LEFT_PATH = '/workspace/ws-a/w/flow-1'

const workspace = (id: string) => ({ id, name: id, ownerId: 'owner', permissions: 'write' })

let root: Root | undefined
let exit: ReturnType<typeof useWorkspaceExit> | undefined

function Probe({ workspaceId }: { workspaceId: string }) {
  exit = useWorkspaceExit(workspaceId)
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
    for (let i = 0; i < 10; i++) await flushMacrotask()
  })
}

describe('leaving the open workspace', () => {
  let refuseLeave: (error: unknown) => void = () => {}

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    mockRequestJson.mockReset()
    vi.mocked(toastError).mockClear()
    nextNavigationMockFns.mockUsePathname.mockReturnValue(LEFT_PATH)
    window.history.replaceState(null, '', LEFT_PATH)
    authClientMockFns.mockUseSession.mockReturnValue({ data: { user: { id: 'me' } } })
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
    exit = undefined
  })

  const refusal = () =>
    new ApiClientError({ status: 400, message: 'Cannot remove the last admin', body: {} })

  it.each([
    ['its landing page', '/workspace/ws-b/home'],
    ['a workflow its landing page redirected to', '/workspace/ws-b/w/flow-1'],
  ])(
    'returns the user to where they were when the leave is refused from %s',
    async (_, landedAt) => {
      const client = queryClient()
      render(client, 'ws-a')
      await flush()

      let leaving: Promise<void> | undefined
      act(() => {
        leaving = exit?.leaveWorkspace()
      })
      await flush()
      expect(push).toHaveBeenLastCalledWith('/workspace/ws-b')

      window.history.replaceState(null, '', landedAt)
      refuseLeave(refusal())
      await act(() => expect(leaving).rejects.toThrow('Cannot remove the last admin'))
      expect(push).toHaveBeenLastCalledWith(LEFT_PATH)
    }
  )

  it('leaves a user who has moved on to another workspace where they are', async () => {
    const client = queryClient()
    render(client, 'ws-a')
    await flush()

    let leaving: Promise<void> | undefined
    act(() => {
      leaving = exit?.leaveWorkspace()
    })
    await flush()

    window.history.replaceState(null, '', '/workspace/ws-c/home')
    refuseLeave(refusal())
    await act(() => expect(leaving).rejects.toThrow('Cannot remove the last admin'))
    expect(push).not.toHaveBeenCalledWith(LEFT_PATH)
    // The page holding the confirm is gone, so the refusal surfaces as a toast.
    expect(toastError).toHaveBeenCalledWith("Couldn't leave workspace", expect.any(ApiClientError))
  })
})
