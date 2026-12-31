/**
 * @vitest-environment jsdom
 */

import { act, type ReactNode } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import {
  type LogFilters,
  logKeys,
  NEW_LOG_COUNT_STALE_TIME,
  useCancelExecution,
  useLogPanelDetail,
  useLogSnapshotUpdates,
  useLogsSnapshot,
  useLogTraceSpans,
  useNewLogCount,
} from '@/hooks/queries/logs'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

function renderHookWithClient<T>(useHook: () => T): {
  result: () => T
  unmount: () => void
  rerender: () => void
  queryClient: QueryClient
} {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  const container = document.createElement('div')
  const root: Root = createRoot(container)
  let latest: T

  function Probe() {
    latest = useHook()
    return null
  }

  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }

  act(() => {
    root.render(
      <Wrapper>
        <Probe />
      </Wrapper>
    )
  })

  return {
    result: () => latest,
    unmount: () => {
      act(() => root.unmount())
      queryClient.clear()
    },
    rerender: () =>
      act(() =>
        root.render(
          <Wrapper>
            <Probe />
          </Wrapper>
        )
      ),
    queryClient,
  }
}

const SNAPSHOT_AT = '2026-09-24T15:45:00.000Z'
const NEXT_SNAPSHOT_AT = '2026-09-24T15:46:00.000Z'
const LOG_FILTERS: LogFilters = {
  timeRange: 'All time',
  level: 'all',
  workflowIds: [],
  folderIds: [],
  triggers: [],
  searchQuery: '',
  limit: 50,
  sortBy: 'date',
  sortOrder: 'desc',
}

async function flushQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10)
  })
}

describe('manually refreshed logs', () => {
  let unmount: (() => void) | undefined
  let snapshotAt: string
  let newCount: number
  let failRefresh: boolean
  let revision: string

  beforeEach(() => {
    vi.useFakeTimers()
    snapshotAt = SNAPSHOT_AT
    newCount = 0
    failRefresh = false
    revision = 'first-revision'
    mockRequestJson.mockImplementation(async (_contract, { query }) => {
      if (query.startedAfter) return { data: [], nextCursor: null, total: newCount }
      if (query.countOnly) return { data: [], nextCursor: null, total: 1, revision }
      if (failRefresh) throw new Error('Refresh failed')
      return {
        data: [{ id: query.cursor ? 'older-log' : snapshotAt, status: 'running' }],
        nextCursor: query.cursor ? null : 'next-page',
        snapshotAt,
        revision,
      }
    })
  })

  afterEach(() => {
    unmount?.()
    unmount = undefined
    focusManager.setFocused(undefined)
    onlineManager.setOnline(true)
    vi.useRealTimers()
  })

  function useLogs(
    filters = LOG_FILTERS,
    enabled = true,
    workspaceId: string | undefined = 'ws-1'
  ) {
    const list = useLogsSnapshot(workspaceId, filters, { enabled })
    const count = useNewLogCount(
      workspaceId,
      filters,
      list.isPlaceholderData ? undefined : list.data?.pages[0]?.snapshotAt,
      { enabled }
    )
    const updates = useLogSnapshotUpdates(
      workspaceId,
      list.isPlaceholderData ? undefined : list.data?.pages[0],
      { enabled: enabled && (count.data ?? 0) === 0 }
    )
    return { list, count, updates }
  }

  it('pins pagination to the displayed snapshot and acknowledges new logs only after refresh', async () => {
    const hook = renderHookWithClient(() => useLogs())
    unmount = hook.unmount
    await flushQueries()
    newCount = 2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NEW_LOG_COUNT_STALE_TIME)
    })
    await act(async () => {
      await hook.result().list.fetchNextPage()
    })
    await flushQueries()

    expect(hook.result().list.data?.pages).toHaveLength(2)
    expect(hook.result().count.data).toBe(2)
    expect(mockRequestJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ cursor: 'next-page', snapshotAt: SNAPSHOT_AT }),
        signal: expect.any(AbortSignal),
      })
    )

    snapshotAt = NEXT_SNAPSHOT_AT
    newCount = 0
    await act(async () => {
      await hook.result().list.refetch()
    })
    await flushQueries()

    expect(hook.result().list.data?.pages[0]?.logs[0]?.id).toBe(NEXT_SNAPSHOT_AT)
    expect(hook.result().count.data).toBe(0)
    expect(mockRequestJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({
          startedAfter: NEXT_SNAPSHOT_AT,
          countOnly: true,
        }),
      })
    )
  })

  it('stops pagination when a row moves across the sort cursor and recovers on refresh', async () => {
    const hook = renderHookWithClient(() => useLogs({ ...LOG_FILTERS, sortBy: 'cost' }))
    unmount = hook.unmount
    await flushQueries()
    const originalRows = hook.result().list.data?.pages[0]?.logs
    revision = 'cost-changed-revision'
    await act(async () => {
      await hook.result().list.fetchNextPage()
    })
    await flushQueries()

    expect(hook.result().list.data?.pages[0]?.logs).toBe(originalRows)
    expect(hook.result().list.data?.pages[1]).toMatchObject({ logs: [], snapshotChanged: true })
    expect(hook.result().list.hasNextPage).toBe(false)

    snapshotAt = NEXT_SNAPSHOT_AT
    await act(async () => {
      await hook.result().list.refetch()
    })
    await flushQueries()
    expect(hook.result().list.data?.pages.every((page) => !page.snapshotChanged)).toBe(true)
    expect(hook.result().list.data?.pages[1]?.logs).toHaveLength(1)
  })

  it('resets the indicator when filters change and checks the same filters as the list', async () => {
    let filters = LOG_FILTERS
    newCount = 8
    const hook = renderHookWithClient(() => useLogs(filters))
    unmount = hook.unmount
    await flushQueries()
    expect(hook.result().count.data).toBe(8)

    filters = {
      ...LOG_FILTERS,
      workflowIds: ['wf-1'],
      level: 'error',
      sortBy: 'cost',
      sortOrder: 'asc',
    }
    newCount = 0
    hook.rerender()
    expect(hook.result().count.data).toBeUndefined()
    await flushQueries()

    expect(hook.result().count.data).toBe(0)
    expect(mockRequestJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({
          workspaceId: 'ws-1',
          workflowIds: 'wf-1',
          level: 'error',
          sortBy: 'cost',
          sortOrder: 'asc',
          startedAfter: SNAPSHOT_AT,
          countOnly: true,
        }),
      })
    )
  })
})

describe('useCancelExecution', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['completed', 'failed'] as const)(
    'rejects when the run reaches %s instead of cancelled',
    async (status) => {
      mockRequestJson
        .mockResolvedValueOnce({
          success: true,
          executionId: 'execution-1',
          redisAvailable: true,
          durablyRecorded: true,
          locallyAborted: false,
          pausedCancelled: false,
          reason: 'recorded',
        })
        .mockResolvedValueOnce({ data: { id: 'log-1', status } })

      const { result, unmount, queryClient } = renderHookWithClient(() =>
        useCancelExecution('workspace-1')
      )
      const key = logKeys.snapshot('workspace-1', LOG_FILTERS)
      queryClient.setQueryData(key, {
        pages: [
          {
            logs: [{ id: 'log-1', executionId: 'execution-1', status: 'running' }],
            snapshotAt: SNAPSHOT_AT,
            nextCursor: null,
          },
        ],
        pageParams: [null],
      })
      queryClient.setQueryData(logKeys.detail('workspace-1', 'log-1'), {
        id: 'log-1',
        status: 'running',
      })

      await act(async () => {
        await expect(
          result().mutateAsync({
            workflowId: 'workflow-1',
            executionId: 'execution-1',
          })
        ).rejects.toThrow(`Run ${status} before it could be stopped`)
      })
      expect(queryClient.getQueryData(key)).toMatchObject({
        pages: [{ logs: [{ id: 'log-1', status }], snapshotAt: SNAPSHOT_AT }],
      })
      expect(queryClient.getQueryData(logKeys.detail('workspace-1', 'log-1'))).toMatchObject({
        status,
      })
      unmount()
    }
  )

  it('surfaces persistent log lookup failures instead of reporting success', async () => {
    mockRequestJson.mockResolvedValueOnce({
      success: true,
      executionId: 'execution-1',
      redisAvailable: true,
      durablyRecorded: true,
      locallyAborted: false,
      pausedCancelled: false,
      reason: 'recorded',
    })
    mockRequestJson.mockRejectedValue(new Error('network unavailable'))

    const { result, unmount } = renderHookWithClient(() => useCancelExecution('workspace-1'))

    await act(async () => {
      const mutation = result().mutateAsync({
        workflowId: 'workflow-1',
        executionId: 'execution-1',
      })
      const assertion = expect(mutation).rejects.toThrow(
        'Failed to confirm that the run stopped: network unavailable'
      )
      await vi.runAllTimersAsync()
      await assertion
    })
    expect(result().isError).toBe(true)

    unmount()
  })
})

describe('trace span content', () => {
  const outlineSpans = [{ id: 'span-1', name: 'Agent 1', type: 'agent' }]
  const fullSpans = [{ ...outlineSpans[0], input: { prompt: 'hi' }, output: { content: 'hello' } }]
  const outlineLog = {
    id: 'log-1',
    status: 'completed',
    executionData: { traceSpans: outlineSpans, traceSpanContentOmitted: true as const },
  }
  let unmount: (() => void) | undefined
  let failFullRead: boolean
  let runStatus: string

  beforeEach(() => {
    vi.useFakeTimers()
    failFullRead = false
    runStatus = 'completed'
    mockRequestJson.mockImplementation(async (_contract, { query }) => {
      if (query.spans === 'outline') return { data: { ...outlineLog, status: runStatus } }
      if (failFullRead) throw new Error('Read failed')
      return {
        data: { ...outlineLog, status: runStatus, executionData: { traceSpans: fullSpans } },
      }
    })
  })

  afterEach(() => {
    unmount?.()
    unmount = undefined
    vi.useRealTimers()
  })

  function readsOf(shape: 'outline' | 'full'): number {
    return mockRequestJson.mock.calls.filter(([, input]) =>
      shape === 'outline' ? input.query.spans === 'outline' : input.query.spans === undefined
    ).length
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('reads the content only once a view shows it, reporting it loading until then', async () => {
    let enabled = false
    const hook = renderHookWithClient(() => useLogTraceSpans(outlineLog, 'ws-1', enabled))
    unmount = hook.unmount
    await flushQueries()
    expect(mockRequestJson).not.toHaveBeenCalled()

    enabled = true
    hook.rerender()
    expect(hook.result()).toEqual({ status: 'loading' })
    await flushQueries()

    expect(readsOf('full')).toBe(1)
    expect(hook.result()).toEqual({ status: 'ready', traceSpans: fullSpans })
  })

  it('never reads again for a log that already holds the content', async () => {
    const wholeLog = { ...outlineLog, executionData: { traceSpans: fullSpans } }
    const hook = renderHookWithClient(() => useLogTraceSpans(wholeLog, 'ws-1', true))
    unmount = hook.unmount
    await flushQueries()

    expect(mockRequestJson).not.toHaveBeenCalled()
    expect(hook.result()).toEqual({ status: 'ready', traceSpans: fullSpans })
  })

  it('reports a failed read with a retry instead of spans that look empty', async () => {
    failFullRead = true
    const hook = renderHookWithClient(() => useLogTraceSpans(outlineLog, 'ws-1', true))
    unmount = hook.unmount
    await advance(10_000)

    const failed = hook.result()
    expect(failed.status).toBe('error')
    failFullRead = false
    if (failed.status === 'error') failed.retry()
    await flushQueries()
    expect(hook.result()).toEqual({ status: 'ready', traceSpans: fullSpans })
  })

  it('polls a running run with one read at a time, the full one while content shows', async () => {
    runStatus = 'running'
    let showsTraceContent = false
    const hook = renderHookWithClient(() => {
      const panel = useLogPanelDetail('log-1', 'ws-1', { enabled: true, showsTraceContent })
      const trace = useLogTraceSpans(panel.data, 'ws-1', showsTraceContent)
      return { panel, trace }
    })
    unmount = hook.unmount
    await flushQueries()
    await advance(6_000)
    expect(readsOf('outline')).toBe(3)
    expect(readsOf('full')).toBe(0)

    showsTraceContent = true
    hook.rerender()
    await flushQueries()
    expect(hook.result().panel.data?.executionData?.traceSpans).toEqual(fullSpans)
    expect(hook.result().trace).toEqual({ status: 'ready', traceSpans: fullSpans })
    const outlineReads = readsOf('outline')
    const fullReads = readsOf('full')

    await advance(9_000)
    expect(readsOf('outline')).toBe(outlineReads)
    expect(readsOf('full')).toBe(fullReads + 3)

    // The full read stops on its own status, not the outline's.
    runStatus = 'completed'
    await advance(3_000)
    const finalReads = readsOf('full')
    await advance(9_000)
    expect(readsOf('full')).toBe(finalReads)
  })

  it('reads the content again when it shows after the outline moved on, never stepping back', async () => {
    runStatus = 'running'
    let showsTraceContent = true
    const hook = renderHookWithClient(() =>
      useLogPanelDetail('log-1', 'ws-1', { enabled: true, showsTraceContent })
    )
    unmount = hook.unmount
    await flushQueries()
    expect(hook.result().data?.status).toBe('running')

    runStatus = 'completed'
    showsTraceContent = false
    hook.rerender()
    await flushQueries()
    expect(hook.result().data?.status).toBe('completed')
    const fullReads = readsOf('full')

    showsTraceContent = true
    hook.rerender()
    // The cached full read is older than the outline, so it is never shown in its place.
    expect(hook.result().data?.status).toBe('completed')
    await flushQueries()
    expect(readsOf('full')).toBe(fullReads + 1)
    expect(hook.result().data?.executionData?.traceSpans).toEqual(fullSpans)
  })

  it('refreshes the read in use', async () => {
    let showsTraceContent = false
    const hook = renderHookWithClient(() =>
      useLogPanelDetail('log-1', 'ws-1', { enabled: true, showsTraceContent })
    )
    unmount = hook.unmount
    await flushQueries()
    showsTraceContent = true
    hook.rerender()
    await flushQueries()
    const fullReads = readsOf('full')
    const outlineReads = readsOf('outline')

    await act(async () => {
      await hook.result().refetch()
    })
    expect(readsOf('full')).toBe(fullReads + 1)
    expect(readsOf('outline')).toBe(outlineReads)
  })

  it('tries a failed content read again when a view shows it again', async () => {
    failFullRead = true
    let shown = true
    const hook = renderHookWithClient(() => useLogTraceSpans(outlineLog, 'ws-1', shown))
    unmount = hook.unmount
    await advance(10_000)
    expect(hook.result().status).toBe('error')
    // The app's client never retries a failed query on mount by default.
    hook.queryClient.setDefaultOptions({ queries: { retry: false, retryOnMount: false } })

    failFullRead = false
    shown = false
    hook.rerender()
    shown = true
    hook.rerender()
    await flushQueries()
    expect(hook.result()).toEqual({ status: 'ready', traceSpans: fullSpans })
  })

  it('never shows an older full read beside a newer outline, reading it again instead', async () => {
    let shown = true
    const hook = renderHookWithClient(() => useLogTraceSpans(outlineLog, 'ws-1', shown))
    unmount = hook.unmount
    await flushQueries()
    expect(hook.result()).toEqual({ status: 'ready', traceSpans: fullSpans })

    // The trace closes and the outline moves on (the run finished); the full read stays as it was.
    shown = false
    hook.rerender()
    await advance(1_000)
    hook.queryClient.setQueryData(logKeys.detail('ws-1', 'log-1'), outlineLog)
    failFullRead = true
    const fullReads = readsOf('full')

    shown = true
    hook.rerender()
    expect(hook.result().status).toBe('loading')
    await advance(10_000)

    expect(readsOf('full')).toBeGreaterThan(fullReads)
    expect(hook.result().status).toBe('error')
  })

  it('does not read a deleted log again', async () => {
    mockRequestJson.mockImplementation(async () => {
      throw new ApiClientError({ status: 404, message: 'Not found', body: null, rawBody: '' })
    })
    let shown = false
    const hook = renderHookWithClient(() => useLogTraceSpans(outlineLog, 'ws-1', shown))
    unmount = hook.unmount
    // The app's client retries failed reads.
    hook.queryClient.setDefaultOptions({ queries: { retry: 3 } })
    shown = true
    hook.rerender()
    await advance(10_000)

    expect(readsOf('full')).toBe(1)
    expect(hook.result().status).toBe('error')
  })

  it('catches up when the outline moves on while the content is already shown', async () => {
    const hook = renderHookWithClient(() => useLogTraceSpans(outlineLog, 'ws-1', true))
    unmount = hook.unmount
    await flushQueries()
    const fullReads = readsOf('full')

    // A refresh or a hover read moves the outline on; the full read stays enabled throughout.
    await advance(1_000)
    hook.queryClient.setQueryData(logKeys.detail('ws-1', 'log-1'), outlineLog)
    hook.rerender()
    expect(hook.result().status).toBe('loading')
    await flushQueries()

    expect(readsOf('full')).toBe(fullReads + 1)
    expect(hook.result()).toEqual({ status: 'ready', traceSpans: fullSpans })
  })

  it('ends in an error with a retry when the detail never loaded and the content read fails', async () => {
    const listRow = { id: 'log-1', status: 'completed' }
    let failOutline = true
    mockRequestJson.mockImplementation(async (_contract, { query }) => {
      if (query.spans === 'outline' ? failOutline : failFullRead) throw new Error('Read failed')
      return { data: { ...outlineLog, executionData: { traceSpans: fullSpans } } }
    })
    let showsTraceContent = false
    const hook = renderHookWithClient(() => {
      const panel = useLogPanelDetail('log-1', 'ws-1', { enabled: true, showsTraceContent })
      return useLogTraceSpans(panel.data ?? listRow, 'ws-1', showsTraceContent)
    })
    unmount = hook.unmount
    await advance(10_000)

    failFullRead = true
    showsTraceContent = true
    hook.rerender()
    expect(hook.result().status).toBe('loading')
    await advance(10_000)

    const failed = hook.result()
    expect(failed.status).toBe('error')
    failFullRead = false
    failOutline = false
    if (failed.status === 'error') failed.retry()
    await advance(10)
    expect(hook.result()).toEqual({ status: 'ready', traceSpans: fullSpans })
  })
})
