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
import { useLogPanelDetail } from '@/hooks/queries/logs'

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

  /** The logs page's wiring: the panel on `panelLogId`, a row-menu preview on `previewLogId`. */
  function PanelWithPreview({
    panelLogId,
    previewLogId,
  }: {
    panelLogId: string
    previewLogId: string | null
  }) {
    useLogPanelDetail(panelLogId, 'ws-1', { enabled: true, showsTraceContent: false, previewLogId })
    if (!previewLogId) return null
    return <RunPreview logId={previewLogId} workspaceId='ws-1' onClose={() => {}} />
  }

  /** Opens the panel, then the preview partway through the panel's poll interval. */
  async function renderPanelWithPreview(panelLogId: string, previewLogId: string) {
    root = createRoot(document.createElement('div'))
    const renderWith = (preview: string | null) =>
      act(() => {
        root?.render(
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <PanelWithPreview panelLogId={panelLogId} previewLogId={preview} />
            </ToastProvider>
          </QueryClientProvider>
        )
      })
    renderWith(null)
    await advance(1_500)
    renderWith(previewLogId)
    await advance(10)
  }

  function readsOf(logId: string): number {
    return mockRequestJson.mock.calls.filter(([, input]) => input.params.id === logId).length
  }

  it('polls a running run with one read when the preview shows the panel log', async () => {
    mockRequestJson.mockImplementation(async (_contract, { params, query }) => ({
      data: {
        id: params.id,
        status: 'running',
        executionId: 'exec-1',
        executionData: query.spans === 'outline' ? { traceSpanContentOmitted: true } : {},
      },
    }))
    await renderPanelWithPreview('log-1', 'log-1')
    const readsAtOpen = readsOf('log-1')

    await advance(9_000)

    // One read polls every 3 s: the panel's outline poll stops once it shares the preview's read.
    expect(readsOf('log-1')).toBe(readsAtOpen + 3)
  })

  it('keeps a preview of another log on its own read', async () => {
    mockRequestJson.mockImplementation(async (_contract, { params, query }) => ({
      data: {
        id: params.id,
        status: 'running',
        executionId: `exec-${params.id}`,
        executionData: query.spans === 'outline' ? { traceSpanContentOmitted: true } : {},
      },
    }))
    await renderPanelWithPreview('log-1', 'log-2')
    await advance(9_000)

    expect(readsOf('log-1')).toBe(4)
    expect(readsOf('log-2')).toBe(4)
  })
})
