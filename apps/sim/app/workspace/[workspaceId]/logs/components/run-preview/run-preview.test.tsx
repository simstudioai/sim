/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { ToastProvider } from '@sim/emcn'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockExecutionSnapshot } = vi.hoisted(() => ({
  mockExecutionSnapshot: vi.fn((_props: { executionId: string }) => null),
}))

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock(
  '@/app/workspace/[workspaceId]/logs/components/log-details/components/execution-snapshot/execution-snapshot',
  () => ({ ExecutionSnapshot: mockExecutionSnapshot })
)

import { RunPreview } from '@/app/workspace/[workspaceId]/logs/components/run-preview/run-preview'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

describe('RunPreview', () => {
  let root: Root | undefined
  let queryClient: QueryClient
  let failRead: boolean

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    failRead = false
    mockExecutionSnapshot.mockClear()
    mockRequestJson.mockImplementation(async () => {
      if (failRead) throw new Error('Read failed')
      return {
        data: { id: 'log-1', status: 'running', executionId: 'exec-1', executionData: {} },
      }
    })
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = undefined
    queryClient.clear()
    vi.useRealTimers()
  })

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  function render(onClose: () => void) {
    root = createRoot(document.createElement('div'))
    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <RunPreview logId='log-1' workspaceId='ws-1' onClose={onClose} />
          </ToastProvider>
        </QueryClientProvider>
      )
    })
  }

  it('keeps a loaded preview open when a later poll of the running run fails', async () => {
    const onClose = vi.fn()
    render(onClose)
    await advance(10)
    expect(mockExecutionSnapshot).toHaveBeenCalled()

    failRead = true
    await advance(10_000)

    expect(mockRequestJson.mock.calls.length).toBeGreaterThan(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(mockExecutionSnapshot.mock.lastCall?.[0]).toMatchObject({ executionId: 'exec-1' })
  })

  it('closes a preview whose read never loaded', async () => {
    failRead = true
    const onClose = vi.fn()
    render(onClose)
    await advance(10_000)

    expect(onClose).toHaveBeenCalled()
    expect(mockExecutionSnapshot).not.toHaveBeenCalled()
  })
})
