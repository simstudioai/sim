/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { useAuditLogs } from '@/ee/audit-logs/hooks/audit-logs'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

describe('useAuditLogs with a preset window', () => {
  let cleanup: (() => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'))
    mockRequestJson.mockResolvedValue({ data: [], nextCursor: undefined })
  })

  afterEach(() => {
    cleanup?.()
    cleanup = undefined
    vi.useRealTimers()
  })

  /** Mounts the hook the way the settings page does: a fresh filter object on every render. */
  function renderFeed() {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const root = createRoot(document.createElement('div'))
    let feed: ReturnType<typeof useAuditLogs> | undefined

    function Feed() {
      feed = useAuditLogs('org-1', { timeRange: 'Past 30 days' })
      return null
    }
    const render = () =>
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <Feed />
          </QueryClientProvider>
        )
      )

    render()
    cleanup = () => {
      act(() => root.unmount())
      queryClient.clear()
    }
    return {
      rerender: render,
      refetch: () => feed?.refetch(),
      fetchNextPage: () => feed?.fetchNextPage(),
    }
  }

  async function settle(ms = 10) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  function requestedStartDates(): unknown[] {
    return mockRequestJson.mock.calls.map(([, args]) => args.query.startDate)
  }

  it('fetches once while the clock moves between renders', async () => {
    const feed = renderFeed()
    await settle()
    await settle(1000)
    feed.rerender()
    await settle()

    expect(mockRequestJson).toHaveBeenCalledTimes(1)
    expect(requestedStartDates()).toEqual([
      new Date(Date.parse('2026-12-18T12:00:00.000Z') - THIRTY_DAYS_MS).toISOString(),
    ])
  })

  it('keeps the first page window for the pages after it', async () => {
    mockRequestJson.mockImplementation(async (_contract, { query }) => ({
      data: [],
      nextCursor: query.cursor ? undefined : 'cursor-1',
    }))
    const feed = renderFeed()
    await settle()
    await settle(60_000)
    await act(async () => {
      await feed.fetchNextPage()
    })

    const [first, second] = requestedStartDates()
    expect(mockRequestJson.mock.calls[1][1].query.cursor).toBe('cursor-1')
    expect(second).toBe(first)
  })

  it('rolls the window forward to the current time on refetch', async () => {
    const feed = renderFeed()
    await settle()
    await settle(60_000)
    await act(async () => {
      await feed.refetch()
    })

    const [first, second] = requestedStartDates()
    expect(Date.parse(String(second)) - Date.parse(String(first))).toBeGreaterThanOrEqual(60_000)
  })
})
